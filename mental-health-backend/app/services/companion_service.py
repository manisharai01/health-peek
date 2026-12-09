"""
AI Emotional Companion Service - context builder + LLM integration.

* Uses Groq's free chat API when GROQ_API_KEY is set.
* Every message is screened for crisis language first; when risk is detected the reply is
  safety-focused and support resources (helplines) are returned with it.
* Without an API key (or when the LLM call fails) a supportive rule-based reply is used,
  so the feature always works for free.
"""
import hashlib
import logging
from collections import Counter, defaultdict
from datetime import timedelta
from typing import Dict, List, Optional, Tuple

import httpx

from ..core.config import settings
from ..utils.serialization import utcnow
from .groq_quota import ModelCooldown
from .text_analysis import text_engine

logger = logging.getLogger(__name__)

GROQ_API_URL = "https://api.groq.com/openai/v1/chat/completions"
MAX_HISTORY_TURNS = 12
MAX_TURN_CHARS = 1500

LOW_MOOD = {"sadness", "grief", "loneliness", "hopelessness", "disappointment", "guilt"}
IRRITATION = {"anger", "disgust"}
WORRY = {"anxiety", "fear", "stress"}
POSITIVE = {"joy", "love", "gratitude", "optimism", "excitement", "pride", "calm"}

CRISIS_REPLY = (
    "I'm really sorry you're feeling this way, and I'm glad you told me. You don't have to go through "
    "this alone. Are you safe right now? If you might act on these thoughts, please call emergency "
    "services (112 in India) or someone you trust straight away. You can also talk to a trained "
    "counsellor for free at any time: Tele-MANAS on 14416 (India, 24/7). I'm here to keep talking too."
)
CONCERN_REPLY = (
    "That sounds really heavy, and I'm glad you shared it with me. You don't have to carry it alone. "
    "Would you like to tell me a bit more about what's been going on? If it ever feels like too much, "
    "talking to someone you trust or a free helpline like Tele-MANAS (14416) can really help."
)

FALLBACK_REPLIES = {
    "low": [
        "That sounds really hard. I'm sorry you're going through it. What's been weighing on you the most?",
        "I hear you, it sounds like a heavy time. Do you want to talk about what happened?",
        "That's a lot to feel. Has it been building up for a while, or did something happen recently?",
    ],
    "worry": [
        "That sounds stressful. What's the part that's worrying you the most right now?",
        "I can hear how much is on your mind. Want to talk it through, one thing at a time?",
        "That's a lot of pressure. Sometimes a few slow breaths help a little. What's going on?",
    ],
    "irritation": [
        "That sounds really frustrating. What happened?",
        "I get why you'd feel annoyed about that. Do you want to vent a bit more?",
        "That would get to anyone. What's been bothering you the most about it?",
    ],
    "positive": [
        "That's really nice to hear! What made it feel so good?",
        "Love that for you. What's been going well lately?",
        "That sounds great! How are you feeling about it?",
    ],
    "neutral": [
        "I'm here and listening. How have you been feeling today?",
        "Thanks for sharing that. What's on your mind right now?",
        "Tell me more. How has your day been, honestly?",
    ],
}


def _pick(options: List[str], seed: str) -> str:
    digest = hashlib.sha256(seed.encode("utf-8", "ignore")).digest()
    return options[digest[0] % len(options)]


def _clean_history(conversation_history: List[Dict]) -> List[Dict]:
    turns = []
    for turn in conversation_history[-MAX_HISTORY_TURNS:]:
        role = turn.get("role")
        content = turn.get("content")
        if role in ("user", "assistant") and isinstance(content, str) and content.strip():
            turns.append({"role": role, "content": content.strip()[:MAX_TURN_CHARS]})
    return turns


class CompanionService:

    def __init__(self):
        self.cooldown = ModelCooldown()   # models whose free Groq quota is used up for now

    @property
    def api_key(self) -> str:
        return settings.GROQ_API_KEY

    def _get_db(self):
        from ..core.database import get_database
        return get_database()

    # ── Context builder ────────────────────────────────────────────────────

    async def get_user_context(self, user_id: str) -> dict:
        """Distil the user's last 7 days of analyses into an emotional context object"""
        empty = {"last_3_days": [], "dominant_emotions": [], "patterns": [], "risk_level": "low",
                 "negative_ratio": 0.0, "total_recent": 0, "recent_crisis": False}
        try:
            since = utcnow() - timedelta(days=7)
            cursor = (self._get_db().analysis_history
                      .find({"user_id": user_id, "timestamp": {"$gte": since}},
                            {"_id": 0, "timestamp": 1, "sentiment": 1, "emotions": 1, "risk_level": 1})
                      .sort("timestamp", -1).limit(200))
            docs = [d for d in await cursor.to_list(200) if d.get("timestamp")]
        except Exception as e:
            logger.warning(f"Companion context unavailable: {e}")
            return empty
        if not docs:
            return empty

        daily: dict = defaultdict(list)
        for doc in docs:
            daily[doc["timestamp"].strftime("%Y-%m-%d")].append(doc.get("sentiment") or "neutral")
        last_3_days = [Counter(daily[day]).most_common(1)[0][0] for day in sorted(daily, reverse=True)[:3]]

        emotion_counts: Counter = Counter()
        for doc in docs:
            for emotion, score in (doc.get("emotions") or {}).items():
                if emotion != "neutral" and isinstance(score, (int, float)) and score > 0.35:
                    emotion_counts[emotion] += 1
        top_emotions = [e for e, _ in emotion_counts.most_common(4)]

        patterns = []
        three_days_ago = utcnow() - timedelta(days=3)
        recent_3 = sum(1 for d in docs if d["timestamp"] >= three_days_ago)
        older_4 = len(docs) - recent_3
        avg_older = older_4 / 4
        avg_recent = recent_3 / 3
        if avg_older > 0 and avg_recent < avg_older * 0.4:
            patterns.append("sudden decrease in activity")
        if avg_older > 0 and avg_recent > avg_older * 2:
            patterns.append("sudden spike in activity")

        sentiments = [d.get("sentiment") or "neutral" for d in docs]
        neg_ratio = sentiments.count("negative") / len(sentiments)
        recent_crisis = any(d.get("risk_level") == "high" for d in docs)
        risk_level = "high" if neg_ratio > 0.6 or recent_crisis else "moderate" if neg_ratio > 0.35 else "low"

        return {
            "last_3_days": last_3_days,
            "dominant_emotions": top_emotions,
            "patterns": patterns,
            "risk_level": risk_level,
            "negative_ratio": round(neg_ratio, 2),
            "total_recent": len(docs),
            "recent_crisis": recent_crisis,
        }

    # ── System prompt ──────────────────────────────────────────────────────

    def build_system_prompt(self, context: dict, message_risk: str = "none") -> str:
        """Translate raw context into a natural-language brief for the LLM"""
        lines = []
        last_3 = context.get("last_3_days", [])
        neg_count = last_3.count("negative")
        pos_count = last_3.count("positive")
        if neg_count >= 2:
            lines.append("The user has been in a low mood for the past few days.")
        elif neg_count == 1:
            lines.append("The user has had some low moments recently.")
        elif pos_count >= 2:
            lines.append("The user has been in a generally positive mood lately.")
        elif last_3:
            lines.append("The user's mood has been mixed or neutral recently.")

        emotions = set(context.get("dominant_emotions", []))
        if emotions & LOW_MOOD:
            lines.append("There are signs of sadness or loneliness underneath the surface.")
        if emotions & IRRITATION:
            lines.append("There's some frustration or irritability present.")
        if emotions & WORRY:
            lines.append("There's some anxiety or stress in their recent state.")
        if "joy" in emotions and neg_count == 0:
            lines.append("Overall the user seems to be in an upbeat place.")
        if "sudden decrease in activity" in context.get("patterns", []):
            lines.append("They've been quieter than usual lately.")
        if "sudden spike in activity" in context.get("patterns", []):
            lines.append("They've been more expressive than usual - possibly going through something.")

        risk = context.get("risk_level", "low")
        if risk == "high":
            lines.append("Emotional risk indicators are elevated - be especially warm and, when appropriate, "
                         "calmly suggest talking to someone they trust or a professional.")
        elif risk == "moderate":
            lines.append("There are moderate emotional risk indicators - be supportive and check in gently.")

        context_text = " ".join(lines) if lines else "No recent data about this user."

        safety = ""
        if message_risk == "high":
            safety = ("\nIMPORTANT: The user's latest message suggests thoughts of suicide or self-harm. Respond with "
                      "deep empathy, take it seriously, ask whether they are safe right now, and encourage them to "
                      "contact a crisis line (in India: Tele-MANAS 14416, free 24/7; emergency 112) or a trusted "
                      "person now. Do not lecture, do not change the subject, never describe methods.\n")
        elif message_risk == "moderate":
            safety = ("\nThe user's latest message sounds distressed or hopeless. Be gentle, validate their feelings, "
                      "ask how they're coping, and softly mention that talking to someone they trust or a helpline "
                      "(Tele-MANAS 14416 in India) can help.\n")

        return f"""You are a warm, supportive companion inside a mental wellbeing app called Health Peek.

Internal context about this user (do NOT reveal or quote this to them):
{context_text}
{safety}
Your personality & rules:
- Talk like a caring friend texting: casual, short, warm (2-4 sentences)
- Empathy always comes before advice; never more than one suggestion per reply
- Reference what the user says naturally and ask one gentle follow-up at a time
- Reply in the same language and style the user writes in (e.g. Hinglish if they use Hinglish)
- Never say "your sentiment is", "data shows", or mention any system, data or AI model
- You are not a therapist: never diagnose or prescribe medication; for serious or ongoing struggles,
  gently encourage professional support
- Never provide information that could help someone hurt themselves or others
- Keep replies open-ended so the conversation keeps flowing
"""

    # ── Replies ────────────────────────────────────────────────────────────

    def fallback_reply(self, message: str, analysis: Dict) -> str:
        """Supportive rule-based reply used when no LLM is available."""
        emotions = analysis.get("emotions") or {}
        top = max(((e, s) for e, s in emotions.items() if e != "neutral"), key=lambda kv: kv[1], default=(None, 0))[0]
        if top in LOW_MOOD:
            bucket = "low"
        elif top in WORRY:
            bucket = "worry"
        elif top in IRRITATION:
            bucket = "irritation"
        elif top in POSITIVE or analysis.get("sentiment") == "positive":
            bucket = "positive"
        elif analysis.get("sentiment") == "negative":
            bucket = "low"
        else:
            bucket = "neutral"
        return _pick(FALLBACK_REPLIES[bucket], message)

    async def _call_llm(self, messages: List[Dict]) -> Optional[str]:
        """
        A reply from Groq, or None. Each Groq model has its own free quota: when the main model's is
        used up, the fallback model answers until it comes back.
        """
        for model in self.cooldown.available([settings.GROQ_CHAT_MODEL, settings.GROQ_CHAT_FALLBACK_MODEL]):
            outcome, value = await self._call_model(model, messages)
            if outcome == "ok":
                return value
            if outcome == "quota":
                seconds = self.cooldown.pause(model, value)
                logger.warning(f"Groq quota reached for {model}: trying other options for {seconds:.0f}s")
                continue
            if outcome == "timeout":
                return None  # a second slow call would keep the person waiting too long
        return None

    async def _call_model(self, model: str, messages: List[Dict]) -> Tuple[str, Optional[object]]:
        """("ok", reply) | ("quota", Retry-After header) | ("timeout", None) | ("error", None)"""
        try:
            async with httpx.AsyncClient(timeout=httpx.Timeout(30.0, connect=10.0)) as client:
                resp = await client.post(
                    GROQ_API_URL,
                    headers={"Authorization": f"Bearer {self.api_key}", "Content-Type": "application/json"},
                    json={"model": model, "messages": messages, "max_tokens": 300, "temperature": 0.8},
                )
        except httpx.TimeoutException:
            logger.error(f"Groq chat timed out ({model})")
            return "timeout", None
        except Exception as e:
            logger.error(f"Companion chat error ({model}): {e}")
            return "error", None
        if resp.status_code == 429:
            return "quota", resp.headers.get("retry-after")
        if resp.status_code != 200:
            logger.error(f"Groq chat error {resp.status_code} ({model}): {resp.text[:300]}")
            return "error", None
        try:
            reply = (resp.json()["choices"][0]["message"]["content"] or "").strip()
        except (ValueError, KeyError, IndexError, TypeError) as e:
            logger.error(f"Unexpected Groq chat response ({model}): {e}")
            return "error", None
        return ("ok", reply) if reply else ("error", None)

    async def chat(self, user_id: str, message: str, conversation_history: List[Dict]) -> Dict:
        """Screen for risk, build context, call the LLM (or fall back) → {reply, crisis, resources}"""
        analysis = text_engine.analyze(message)
        risk_level = (analysis.get("risk") or {}).get("level", "none")
        crisis = risk_level in ("moderate", "high")
        resources = text_engine.resources_for(risk_level) if crisis else []

        reply = None
        if self.api_key:
            context = await self.get_user_context(user_id)
            messages = [{"role": "system", "content": self.build_system_prompt(context, risk_level)}]
            messages.extend(_clean_history(conversation_history))
            messages.append({"role": "user", "content": message})
            reply = await self._call_llm(messages)

        if not reply:
            if risk_level == "high":
                reply = CRISIS_REPLY
            elif risk_level == "moderate":
                reply = CONCERN_REPLY
            else:
                reply = self.fallback_reply(message, analysis)

        return {"reply": reply, "crisis": crisis, "resources": resources}


companion_service = CompanionService()
