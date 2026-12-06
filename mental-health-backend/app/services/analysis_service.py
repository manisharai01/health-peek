from motor.motor_asyncio import AsyncIOMotorCollection
from bson import ObjectId
from collections import Counter, defaultdict
from datetime import timedelta
from typing import List, Dict, Optional
import logging
from ..core.database import get_database
from ..models.schemas import MoodTrendPoint
from ..utils.serialization import utcnow, to_local

logger = logging.getLogger(__name__)

# Single-message history = everything that did not come from a chat import
SINGLE_ONLY = {"$or": [{"source": {"$exists": False}}, {"source": {"$ne": "bulk_import"}}]}
DASHBOARD_DOC_LIMIT = 50000   # newest documents considered for one dashboard computation
SENTIMENT_VALUE = {"positive": 1.0, "negative": -1.0, "neutral": 0.0}


def _range_start(time_range: Optional[str]):
    if not time_range or time_range == "all":
        return None
    days = int(time_range.rstrip("d"))
    return utcnow() - timedelta(days=days)


def _score_of(doc: Dict) -> float:
    """Polarity in -1..1 (newer docs store VADER's compound; older ones only the label)."""
    compound = doc.get("compound")
    if isinstance(compound, (int, float)):
        return float(compound)
    return SENTIMENT_VALUE.get(doc.get("sentiment"), 0.0) * float(doc.get("confidence") or 0.5)


class AnalysisService:
    def __init__(self):
        self.db = None
        self.analysis_collection: AsyncIOMotorCollection = None

    def _get_collections(self):
        """Get database collections"""
        if self.db is None:
            self.db = get_database()
            self.analysis_collection = self.db.analysis_history
            self.chat_analyses_collection = self.db.chat_analyses

    async def save_analysis(self, user_id: str, message: str, sentiment: str,
                            confidence: float, emotions: Dict, emoji_analysis: Optional[Dict] = None,
                            source: Optional[str] = None, extra: Optional[Dict] = None) -> str:
        """Save analysis result to database"""
        self._get_collections()
        now = utcnow()
        analysis_doc = {
            "user_id": user_id,
            "message": message,
            "sentiment": sentiment,
            "confidence": confidence,
            "emotions": emotions,
            "emoji_analysis": emoji_analysis,
            "timestamp": now,
            "created_at": now,
            "source": source or "direct",
        }
        if extra:
            analysis_doc.update({k: v for k, v in extra.items() if v is not None})
        result = await self.analysis_collection.insert_one(analysis_doc)
        return str(result.inserted_id)

    @staticmethod
    def build_extra(result: Dict) -> Dict:
        """Fields from a TextAnalysisEngine result worth storing with an analysis."""
        return {
            "compound": result.get("compound"),
            "scores": result.get("scores"),
            "risk_level": (result.get("risk") or {}).get("level"),
            "language": result.get("language"),
        }

    def _query(self, user_id: str, time_range: Optional[str], include_imports: bool) -> Dict:
        query: Dict = {"user_id": user_id}
        if not include_imports:
            query.update(SINGLE_ONLY)
        start = _range_start(time_range)
        if start is not None:
            query["timestamp"] = {"$gte": start}
        return query

    async def get_user_analyses(self, user_id: str, limit: int = 50, offset: int = 0,
                                time_range: Optional[str] = None, include_imports: bool = False) -> List[Dict]:
        """
        A user's analyses, newest first. By default only single/voice analyses (the history list);
        include_imports=True also returns the user's own messages from imported chats
        (suggestions, reports and exports should reflect everything).
        """
        self._get_collections()
        cursor = (self.analysis_collection.find(self._query(user_id, time_range, include_imports))
                  .sort("timestamp", -1).skip(max(0, offset)).limit(max(1, min(limit, 5000))))
        analyses = []
        async for doc in cursor:
            doc["id"] = str(doc.pop("_id"))
            doc["analysis_id"] = doc["id"]
            analyses.append(doc)
        return analyses

    async def count_user_analyses(self, user_id: str, include_imports: bool = False) -> int:
        self._get_collections()
        return await self.analysis_collection.count_documents(self._query(user_id, None, include_imports))

    async def _range_docs(self, user_id: str, time_range: str) -> List[Dict]:
        self._get_collections()
        projection = {"_id": 0, "timestamp": 1, "sentiment": 1, "confidence": 1, "compound": 1,
                      "emotions": 1, "source": 1, "risk_level": 1}
        cursor = (self.analysis_collection.find(self._query(user_id, time_range, True), projection)
                  .sort("timestamp", -1).limit(DASHBOARD_DOC_LIMIT))
        return await cursor.to_list(length=DASHBOARD_DOC_LIMIT)

    async def get_dashboard_data(self, user_id: str, time_range: str = "30d", tz_offset: int = 0) -> Dict:
        """Dashboard statistics over direct analyses, voice notes and the user's imported chat messages."""
        docs = await self._range_docs(user_id, time_range)
        if not docs:
            return {
                "wellbeingScore": 0.0,
                "riskLevel": "Unknown",
                "communicationFrequency": 0,
                "description": "Start analyzing messages to see your insights",
                "totalAnalyses": 0,
                "averageConfidence": 0.0,
                "sentimentDistribution": {"positive": 0, "negative": 0, "neutral": 0},
                "messagesPerDay": 0.0,
                "activeDays": 0,
                "trend": "insufficient_data",
                "topEmotions": [],
                "sourceBreakdown": {"direct": 0, "chat_import": 0, "voice": 0},
                "isEmpty": True,
            }

        total = len(docs)
        counts = Counter(d.get("sentiment", "neutral") for d in docs)
        distribution = {k: counts.get(k, 0) for k in ("positive", "negative", "neutral")}
        avg_conf = sum(float(d.get("confidence") or 0) for d in docs) / total
        scores = [_score_of(d) for d in docs]
        mean_score = sum(scores) / total

        # Wellbeing 0–10: centred on 5, driven by the average polarity and by the positive/negative
        # balance (neutral messages pull towards the middle instead of being ignored).
        pos_ratio = distribution["positive"] / total
        neg_ratio = distribution["negative"] / total
        wellbeing = 5 + 3.5 * mean_score + 2.5 * (pos_ratio - neg_ratio)
        wellbeing = max(0.0, min(10.0, wellbeing))

        if wellbeing >= 6.5:
            risk_level = "Low"
            description = "Your recent messages lean positive. Keep doing what helps you feel this way!"
        elif wellbeing >= 4.0:
            risk_level = "Medium"
            if distribution["neutral"] / total >= 0.6:
                description = "Your recent messages are mostly neutral. Checking in with how you feel can add useful insight."
            else:
                description = "A mix of ups and downs lately. Small self-care habits and talking things through can help."
        else:
            risk_level = "High"
            description = ("Your recent messages carry a lot of difficult feelings. Consider reaching out to someone "
                           "you trust or a professional — you don't have to handle this alone.")

        # Explicit suicide/self-harm language outranks the average mood: one such message in the period
        # must not read as "Low" risk just because the other messages were cheerful.
        crisis = sum(1 for d in docs if d.get("risk_level") == "high")
        if crisis:
            risk_level = "High"
            description = (f"{crisis} message{'s' if crisis != 1 else ''} in this period included language about "
                           "suicide or self-harm. If you're struggling, please reach out to someone you trust or a "
                           "free, confidential helpline — you don't have to go through this alone.")

        local_days = {to_local(d["timestamp"], tz_offset).date() for d in docs if d.get("timestamp")}
        if time_range == "all":
            first = min(d["timestamp"] for d in docs if d.get("timestamp"))
            span_days = max(1, (utcnow() - first).days + 1)
        else:
            span_days = int(time_range.rstrip("d"))

        # Trend: compare the average polarity of the older and newer halves of the range
        trend = "insufficient_data"
        if total >= 6:
            chronological = list(reversed(scores))
            half = len(chronological) // 2
            older = sum(chronological[:half]) / half
            newer = sum(chronological[half:]) / (len(chronological) - half)
            delta = newer - older
            trend = "improving" if delta > 0.1 else "declining" if delta < -0.1 else "stable"

        emotion_totals: Counter = Counter()
        for d in docs:
            for emotion, score in (d.get("emotions") or {}).items():
                if emotion != "neutral" and isinstance(score, (int, float)):
                    emotion_totals[emotion] += score
        emotion_sum = sum(emotion_totals.values()) or 1
        top_emotions = [{"emotion": e, "share": round(v / emotion_sum, 3)} for e, v in emotion_totals.most_common(5)]

        sources = Counter()
        for d in docs:
            src = d.get("source")
            sources["chat_import" if src == "bulk_import" else "voice" if src == "voice" else "direct"] += 1

        return {
            "wellbeingScore": round(wellbeing, 1),
            "riskLevel": risk_level,
            "communicationFrequency": total,
            "description": description,
            "totalAnalyses": total,
            "averageConfidence": round(avg_conf, 2),
            "sentimentDistribution": distribution,
            "messagesPerDay": round(total / span_days, 2),
            "activeDays": len(local_days),
            "trend": trend,
            "topEmotions": top_emotions,
            "sourceBreakdown": {k: sources.get(k, 0) for k in ("direct", "chat_import", "voice")},
            "isEmpty": False,
        }

    async def get_mood_trends(self, user_id: str, time_range: str = "30d", tz_offset: int = 0) -> Dict:
        """Daily mood (user-local days) over direct analyses and imported chat messages."""
        docs = await self._range_docs(user_id, time_range)
        by_day: Dict[str, List[Dict]] = defaultdict(list)
        for d in docs:
            if d.get("timestamp"):
                by_day[to_local(d["timestamp"], tz_offset).strftime("%Y-%m-%d")].append(d)

        trends = []
        for day in sorted(by_day):
            items = by_day[day]
            counts = Counter(i.get("sentiment", "neutral") for i in items)
            avg_score = sum(_score_of(i) for i in items) / len(items)
            # Dominant mood from the average polarity (ties no longer default to "positive")
            dominant = "positive" if avg_score >= 0.05 else "negative" if avg_score <= -0.05 else "neutral"
            trends.append(MoodTrendPoint(
                date=day,
                sentiment=dominant,
                confidence=round(sum(float(i.get("confidence") or 0) for i in items) / len(items), 2),
                count=len(items),
                positive=counts.get("positive", 0),
                negative=counts.get("negative", 0),
                neutral=counts.get("neutral", 0),
                averageScore=round(avg_score, 3),
            ))
        return {"trends": trends, "timeRange": time_range, "totalDataPoints": len(trends)}

    async def get_analysis_by_id(self, analysis_id: str, user_id: str) -> Optional[Dict]:
        """Get specific analysis by ID"""
        self._get_collections()
        if not ObjectId.is_valid(analysis_id):
            return None
        analysis = await self.analysis_collection.find_one({"_id": ObjectId(analysis_id), "user_id": user_id})
        if analysis:
            analysis["id"] = str(analysis.pop("_id"))
            analysis["analysis_id"] = analysis["id"]
        return analysis

    async def delete_analysis(self, analysis_id: str, user_id: str) -> bool:
        """Delete analysis"""
        self._get_collections()
        if not ObjectId.is_valid(analysis_id):
            return False
        result = await self.analysis_collection.delete_one({"_id": ObjectId(analysis_id), "user_id": user_id})
        return result.deleted_count > 0


# Singleton instance
analysis_service = AnalysisService()
