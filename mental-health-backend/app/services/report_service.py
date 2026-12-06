"""
Professional Mental Health Report Generation Service

Generates PDF reports:
- Personal Mental Health Report (for self-reflection)
- Clinical Summary Report (to share with a healthcare provider)
- Data Charts and Visualizations

PDF/chart rendering is CPU-bound, so the public async methods run the work in a worker
thread (one report at a time, to keep memory low on small instances).
"""

import asyncio
import io
import logging
import threading
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional
from xml.sax.saxutils import escape

import matplotlib
matplotlib.use("Agg")  # Non-interactive backend
import matplotlib.dates as mdates  # noqa: E402
from matplotlib.figure import Figure  # noqa: E402
from matplotlib.ticker import MaxNLocator  # noqa: E402
from PIL import Image as PILImage  # noqa: E402
from reportlab.lib import colors  # noqa: E402
from reportlab.lib.enums import TA_CENTER, TA_JUSTIFY  # noqa: E402
from reportlab.lib.pagesizes import letter  # noqa: E402
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet  # noqa: E402
from reportlab.lib.units import inch  # noqa: E402
from reportlab.platypus import (  # noqa: E402
    Image, KeepTogether, PageBreak, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle,
)

from .text_analysis import SUPPORT_RESOURCES  # noqa: E402

logger = logging.getLogger(__name__)

SENTIMENT_VALUE = {"positive": 1.0, "negative": -1.0, "neutral": 0.0}
TIME_RANGE_LABELS = {"7d": "Last 7 days", "30d": "Last 30 days", "90d": "Last 90 days", "all": "All time"}
PRIORITY_COLORS = {"critical": colors.red, "high": colors.orange, "medium": colors.blue, "low": colors.green}
EMOTION_COLORS = {
    "joy": "#4CAF50", "love": "#E91E63", "gratitude": "#8BC34A", "optimism": "#CDDC39",
    "excitement": "#FF9800", "pride": "#FFC107", "calm": "#26A69A", "surprise": "#FFB74D",
    "sadness": "#2196F3", "grief": "#3F51B5", "loneliness": "#5C6BC0", "disappointment": "#78909C",
    "anger": "#F44336", "anxiety": "#9C27B0", "fear": "#7B1FA2", "stress": "#FF7043",
    "disgust": "#795548", "guilt": "#8D6E63", "hopelessness": "#455A64", "other": "#9E9E9E",
}
HEADER_BLUE = colors.HexColor("#2c5f8d")


def _esc(value: Any) -> str:
    """Escape text for ReportLab's mini-markup (user names, recommendation text, etc.)."""
    return escape("" if value is None else str(value))


def _parse_ts(ts: Any) -> Optional[datetime]:
    """Stored timestamps are naive UTC datetimes (older data may hold ISO strings)."""
    if isinstance(ts, datetime):
        dt = ts
    elif isinstance(ts, str) and ts:
        try:
            dt = datetime.fromisoformat(ts.replace("Z", "+00:00"))
        except ValueError:
            return None
    else:
        return None
    if dt.tzinfo is not None:
        dt = dt.astimezone(timezone.utc).replace(tzinfo=None)
    return dt


def _score_of(analysis: Dict) -> float:
    """Polarity in -1..1 (VADER compound when stored, else the label weighted by confidence)."""
    compound = analysis.get("compound")
    if isinstance(compound, (int, float)):
        return max(-1.0, min(1.0, float(compound)))
    confidence = analysis.get("confidence")
    confidence = float(confidence) if isinstance(confidence, (int, float)) else 0.5
    return SENTIMENT_VALUE.get((analysis.get("sentiment") or "").lower(), 0.0) * confidence


def _dominant_emotion(emotions: Any) -> Optional[str]:
    """Strongest real emotion of one analysis ('neutral' means no emotion)."""
    if not isinstance(emotions, dict):
        return None
    best, best_score = None, 0.0
    for emotion, score in emotions.items():
        name = str(emotion).lower()
        if name == "neutral" or not isinstance(score, (int, float)):
            continue
        if score > best_score:
            best, best_score = name, float(score)
    return best


def _fmt_date(dt: Optional[datetime]) -> str:
    return dt.strftime("%d %b %Y") if dt else "N/A"


def _pct(part: int, total: int) -> float:
    return (part / total * 100.0) if total else 0.0


def _count(n: int, noun: str) -> str:
    """'1 message', '3 messages'."""
    return f"{n} {noun}{'' if n == 1 else 's'}"


def _fig_to_buffer(fig: Figure) -> io.BytesIO:
    buffer = io.BytesIO()
    fig.savefig(buffer, format="png", dpi=150, bbox_inches="tight")
    buffer.seek(0)
    return buffer


class MentalHealthReportGenerator:
    """Generate professional mental health reports in PDF format"""

    def __init__(self):
        self.styles = getSampleStyleSheet()
        self._setup_custom_styles()
        self._lock = threading.Lock()

    def _setup_custom_styles(self):
        """Create custom paragraph styles for professional reports"""
        self.styles.add(ParagraphStyle(
            name="ReportTitle", parent=self.styles["Heading1"], fontSize=24,
            textColor=colors.HexColor("#1a5490"), spaceAfter=30, alignment=TA_CENTER,
            fontName="Helvetica-Bold",
        ))
        self.styles.add(ParagraphStyle(
            name="SectionHeader", parent=self.styles["Heading2"], fontSize=16,
            textColor=HEADER_BLUE, spaceAfter=12, spaceBefore=20, fontName="Helvetica-Bold",
        ))
        self.styles.add(ParagraphStyle(
            name="Clinical", parent=self.styles["Normal"], fontSize=10, textColor=colors.black,
            spaceAfter=10, alignment=TA_JUSTIFY, fontName="Helvetica", leading=14,
        ))
        self.styles.add(ParagraphStyle(
            name="Recommendation", parent=self.styles["Normal"], fontSize=10,
            textColor=colors.HexColor("#2d5016"), spaceAfter=8, leftIndent=20, fontName="Helvetica",
            leading=14,
        ))
        self.styles.add(ParagraphStyle(
            name="Footer", parent=self.styles["Normal"], fontSize=8, textColor=colors.grey,
            alignment=TA_CENTER,
        ))
        self.styles.add(ParagraphStyle(
            name="Callout", parent=self.styles["Normal"], fontSize=10, leading=15,
            backColor=colors.HexColor("#fff4e5"), borderColor=colors.HexColor("#f5a623"),
            borderWidth=1, borderPadding=8, spaceBefore=8, spaceAfter=16,
        ))
        self.styles.add(ParagraphStyle(
            name="Cell", parent=self.styles["Normal"], fontSize=10, leading=13,
        ))

    # ── Page decoration ────────────────────────────────────────────────────

    def _add_header_footer(self, canvas_obj, doc, report_type: str, generated_on: str):
        """Add header and footer to each page"""
        canvas_obj.saveState()
        canvas_obj.setFont("Helvetica-Bold", 10)
        canvas_obj.setFillColor(colors.HexColor("#1a5490"))
        canvas_obj.drawString(inch, letter[1] - 0.5 * inch, f"Mental Health {report_type}")

        canvas_obj.setFont("Helvetica", 8)
        canvas_obj.setFillColor(colors.grey)
        canvas_obj.drawRightString(letter[0] - inch, 0.5 * inch, f"Generated on {generated_on} | Page {doc.page}")

        canvas_obj.setFillColor(colors.red)
        canvas_obj.drawCentredString(letter[0] / 2, 0.3 * inch, "CONFIDENTIAL - PERSONAL HEALTH INFORMATION")
        canvas_obj.restoreState()

    def _image(self, buffer: io.BytesIO, width: float, max_height: float = 4.5 * inch) -> Image:
        """Image flowable that keeps the chart's aspect ratio."""
        buffer.seek(0)
        with PILImage.open(buffer) as img:
            px_w, px_h = img.size
        buffer.seek(0)
        height = width * px_h / px_w
        if height > max_height:
            width, height = width * max_height / height, max_height
        return Image(buffer, width=width, height=height)

    # ── Charts (matplotlib object API: no global pyplot state, thread-safe) ──

    @staticmethod
    def _local_points(analyses: List[Dict], tz_offset: int):
        for analysis in analyses:
            ts = _parse_ts(analysis.get("timestamp"))
            if ts is not None:
                yield ts - timedelta(minutes=tz_offset), analysis

    @staticmethod
    def _date_axis(ax):
        locator = mdates.AutoDateLocator(minticks=3, maxticks=10)
        ax.xaxis.set_major_locator(locator)
        ax.xaxis.set_major_formatter(mdates.ConciseDateFormatter(locator))

    def _create_mood_chart(self, analyses: List[Dict], tz_offset: int = 0) -> Optional[io.BytesIO]:
        """Daily average mood score (-1..1) with a 7-day rolling average."""
        try:
            daily: Dict = defaultdict(list)
            for local_dt, analysis in self._local_points(analyses, tz_offset):
                daily[local_dt.date()].append(_score_of(analysis))
            if not daily:
                return None

            days = sorted(daily)
            x = [datetime.combine(d, datetime.min.time()) for d in days]
            y = [sum(daily[d]) / len(daily[d]) for d in days]

            fig = Figure(figsize=(10, 4))
            ax = fig.add_subplot(111)
            ax.plot(x, y, marker="o", linewidth=2, markersize=4, color="#2c5f8d", label="Daily average")
            if len(days) >= 10:
                rolling = [sum(y[max(0, i - 6):i + 1]) / len(y[max(0, i - 6):i + 1]) for i in range(len(y))]
                ax.plot(x, rolling, linestyle="--", linewidth=1.5, color="#f39c12", label="7-day average")
            ax.axhline(y=0, color="gray", linestyle="--", alpha=0.5)
            ax.fill_between(x, y, 0, where=[v >= 0 for v in y], interpolate=True, alpha=0.25,
                            color="green", label="Positive")
            ax.fill_between(x, y, 0, where=[v < 0 for v in y], interpolate=True, alpha=0.25,
                            color="red", label="Negative")
            ax.set_ylim(-1.05, 1.05)
            if len(x) == 1:
                ax.set_xlim(x[0] - timedelta(days=1), x[0] + timedelta(days=1))
            ax.set_xlabel("Date", fontsize=10)
            ax.set_ylabel("Mood score (-1 to +1)", fontsize=10)
            ax.set_title("Mood Trends Over Time", fontsize=12, fontweight="bold")
            ax.legend(loc="upper left", fontsize=8)
            ax.grid(True, alpha=0.3)
            self._date_axis(ax)
            fig.tight_layout()
            return _fig_to_buffer(fig)
        except Exception as e:
            logger.error(f"Error creating mood chart: {e}", exc_info=True)
            return None

    def _create_emotion_distribution_chart(self, analyses: List[Dict]) -> Optional[io.BytesIO]:
        """Horizontal bars: how often each emotion was the strongest one in a message."""
        try:
            counts = Counter()
            for analysis in analyses:
                dominant = _dominant_emotion(analysis.get("emotions"))
                if dominant:
                    counts[dominant] += 1
            if not counts:
                return None

            top = counts.most_common(8)
            labels = [emotion for emotion, _ in top]
            values = [count for _, count in top]
            other = sum(counts.values()) - sum(values)
            if other > 0:
                labels.append("other")
                values.append(other)
            total = sum(values)

            fig = Figure(figsize=(8, max(3.0, 0.45 * len(labels) + 1.5)))
            ax = fig.add_subplot(111)
            labels_rev, values_rev = labels[::-1], values[::-1]
            bars = ax.barh([label.capitalize() for label in labels_rev], values_rev,
                           color=[EMOTION_COLORS.get(label, "#9E9E9E") for label in labels_rev])
            for bar, value in zip(bars, values_rev):
                ax.text(bar.get_width() + max(values) * 0.01, bar.get_y() + bar.get_height() / 2,
                        f"{value / total * 100:.0f}%", va="center", fontsize=9)
            ax.set_xlim(0, max(values) * 1.15)
            ax.set_xlabel("Messages", fontsize=10)
            ax.xaxis.set_major_locator(MaxNLocator(integer=True))
            ax.set_title("Emotion Distribution (strongest emotion per message)", fontsize=12, fontweight="bold")
            ax.grid(True, axis="x", alpha=0.3)
            fig.tight_layout()
            return _fig_to_buffer(fig)
        except Exception as e:
            logger.error(f"Error creating emotion chart: {e}", exc_info=True)
            return None

    def _create_activity_chart(self, analyses: List[Dict], tz_offset: int = 0) -> Optional[io.BytesIO]:
        """Messages analysed per day (per week for long periods)."""
        try:
            daily = Counter(local_dt.date() for local_dt, _ in self._local_points(analyses, tz_offset))
            if not daily:
                return None

            first, last = min(daily), max(daily)
            weekly = (last - first).days > 120
            if weekly:
                buckets = Counter()
                for day, count in daily.items():
                    buckets[day - timedelta(days=day.weekday())] += count
                daily = buckets
            dates = sorted(daily)
            x = [datetime.combine(d, datetime.min.time()) for d in dates]
            counts = [daily[d] for d in dates]

            fig = Figure(figsize=(10, 4))
            ax = fig.add_subplot(111)
            ax.bar(x, counts, width=6 if weekly else 0.8, color="#2c5f8d", alpha=0.75)
            if len(x) == 1:
                ax.set_xlim(x[0] - timedelta(days=2), x[0] + timedelta(days=2))
            ax.set_xlabel("Week starting" if weekly else "Date", fontsize=10)
            ax.set_ylabel("Messages analysed", fontsize=10)
            ax.yaxis.set_major_locator(MaxNLocator(integer=True))
            ax.set_title("Weekly Analysis Activity" if weekly else "Daily Analysis Activity",
                         fontsize=12, fontweight="bold")
            ax.grid(True, alpha=0.3, axis="y")
            self._date_axis(ax)
            fig.tight_layout()
            return _fig_to_buffer(fig)
        except Exception as e:
            logger.error(f"Error creating activity chart: {e}", exc_info=True)
            return None

    # ── Statistics ─────────────────────────────────────────────────────────

    def _calculate_statistics(self, analyses: List[Dict], tz_offset: int = 0) -> Dict[str, Any]:
        """Statistics, risk indicators and patterns for the report period."""
        total = len(analyses)
        stats: Dict[str, Any] = {
            "total_analyses": total,
            "date_range": {"start": None, "end": None, "days": 0},
            "sentiment_distribution": {"positive": 0, "neutral": 0, "negative": 0},
            "emotion_counts": Counter(),
            "average_confidence": 0.0,
            "average_score": 0.0,
            "risk_indicators": [],
            "patterns": [],
            "crisis_messages": 0,
            "concern_messages": 0,
            "sources": Counter(),
            "trend": "insufficient_data",
        }
        if not total:
            return stats

        confidence_sum = 0.0
        score_sum = 0.0
        high_confidence_negative = 0
        timed_scores = []

        for analysis in analyses:
            sentiment = (analysis.get("sentiment") or "neutral").lower()
            if sentiment not in stats["sentiment_distribution"]:
                sentiment = "neutral"
            stats["sentiment_distribution"][sentiment] += 1

            confidence = analysis.get("confidence")
            confidence = float(confidence) if isinstance(confidence, (int, float)) else 0.0
            confidence_sum += confidence
            score = _score_of(analysis)
            score_sum += score
            if sentiment == "negative" and confidence > 0.7:
                high_confidence_negative += 1

            dominant = _dominant_emotion(analysis.get("emotions"))
            if dominant:
                stats["emotion_counts"][dominant] += 1

            risk = analysis.get("risk_level") or (analysis.get("risk") or {}).get("level")
            if risk == "high":
                stats["crisis_messages"] += 1
            elif risk == "moderate":
                stats["concern_messages"] += 1

            source = analysis.get("source")
            stats["sources"]["chat_import" if source == "bulk_import" else "voice" if source == "voice" else "direct"] += 1

            ts = _parse_ts(analysis.get("timestamp"))
            if ts is not None:
                timed_scores.append((ts - timedelta(minutes=tz_offset), score))

        stats["average_confidence"] = confidence_sum / total
        stats["average_score"] = score_sum / total

        if timed_scores:
            timed_scores.sort(key=lambda item: item[0])
            start, end = timed_scores[0][0], timed_scores[-1][0]
            stats["date_range"] = {"start": start, "end": end, "days": (end.date() - start.date()).days + 1}
            if len(timed_scores) >= 6:
                half = len(timed_scores) // 2
                older = sum(s for _, s in timed_scores[:half]) / half
                newer = sum(s for _, s in timed_scores[half:]) / (len(timed_scores) - half)
                delta = newer - older
                stats["trend"] = "improving" if delta > 0.1 else "declining" if delta < -0.1 else "stable"

        dist = stats["sentiment_distribution"]
        negative_ratio = dist["negative"] / total
        positive_ratio = dist["positive"] / total

        # Risk indicators (most serious first)
        if stats["crisis_messages"]:
            n = stats["crisis_messages"]
            stats["risk_indicators"].append({
                "level": "High",
                "description": f"{n} message{'s' if n != 1 else ''} contained language that may indicate "
                               f"thoughts of self-harm or suicide",
            })
        if negative_ratio > 0.6:
            stats["risk_indicators"].append({
                "level": "High",
                "description": f"Predominantly negative sentiment ({negative_ratio * 100:.1f}% of messages)",
            })
        elif negative_ratio > 0.4:
            stats["risk_indicators"].append({
                "level": "Moderate",
                "description": f"Elevated negative sentiment ({negative_ratio * 100:.1f}% of messages)",
            })
        if stats["concern_messages"]:
            n = stats["concern_messages"]
            stats["risk_indicators"].append({
                "level": "Moderate",
                "description": f"{n} message{'s' if n != 1 else ''} expressed hopelessness or intense distress",
            })
        if high_confidence_negative >= 5 and high_confidence_negative / total >= 0.1:
            stats["risk_indicators"].append({
                "level": "Moderate",
                "description": f"Frequent strongly negative messages ({high_confidence_negative} instances)",
            })

        # Patterns
        if negative_ratio > 0.5:
            stats["patterns"].append("Predominantly negative emotional tone")
        elif positive_ratio > 0.5:
            stats["patterns"].append("Predominantly positive emotional tone")
        emotional_messages = sum(stats["emotion_counts"].values())
        if emotional_messages:
            emotion, count = stats["emotion_counts"].most_common(1)[0]
            if count >= 3 and count > emotional_messages * 0.4:
                stats["patterns"].append(f"Most frequent emotion: {emotion} ({_count(count, 'message')})")
        if stats["trend"] == "improving":
            stats["patterns"].append("Mood improved over the period")
        elif stats["trend"] == "declining":
            stats["patterns"].append("Mood declined over the period")

        return stats

    # ── Shared building blocks ────────────────────────────────────────────

    def _period_text(self, stats: Dict, user_info: Dict) -> str:
        label = TIME_RANGE_LABELS.get(user_info.get("time_range") or "", "Selected period")
        rng = stats["date_range"]
        if rng["start"]:
            return f"{label}: {_fmt_date(rng['start'])} to {_fmt_date(rng['end'])} ({_count(rng['days'], 'day')})"
        return label

    def _sources_text(self, stats: Dict) -> str:
        sources = stats["sources"]
        parts = []
        if sources.get("direct"):
            parts.append(f"{sources['direct']} analysed messages")
        if sources.get("chat_import"):
            parts.append(f"{sources['chat_import']} imported chat messages")
        if sources.get("voice"):
            parts.append(f"{sources['voice']} voice notes")
        return ", ".join(parts) or "N/A"

    def _info_table(self, rows: List[List[str]]) -> Table:
        data = [[Paragraph(f"<b>{_esc(k)}</b>", self.styles["Cell"]), Paragraph(_esc(v), self.styles["Cell"])]
                for k, v in rows]
        table = Table(data, colWidths=[1.9 * inch, 4.6 * inch])
        table.setStyle(TableStyle([
            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
            ("TEXTCOLOR", (0, 0), (0, -1), HEADER_BLUE),
            ("GRID", (0, 0), (-1, -1), 0.5, colors.lightgrey),
            ("BACKGROUND", (0, 0), (0, -1), colors.HexColor("#f0f4f8")),
            ("TOPPADDING", (0, 0), (-1, -1), 5),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
        ]))
        return table

    def _sentiment_table(self, stats: Dict) -> Table:
        total = stats["total_analyses"]
        dist = stats["sentiment_distribution"]
        data = [["Sentiment", "Count", "Percentage"]] + [
            [name.capitalize(), str(dist[name]), f"{_pct(dist[name], total):.1f}%"]
            for name in ("positive", "neutral", "negative")
        ]
        table = Table(data, colWidths=[2 * inch, 1.5 * inch, 1.5 * inch])
        table.setStyle(TableStyle([
            ("BACKGROUND", (0, 0), (-1, 0), HEADER_BLUE),
            ("TEXTCOLOR", (0, 0), (-1, 0), colors.whitesmoke),
            ("ALIGN", (0, 0), (-1, -1), "CENTER"),
            ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
            ("FONTSIZE", (0, 0), (-1, 0), 11),
            ("BOTTOMPADDING", (0, 0), (-1, 0), 10),
            ("GRID", (0, 0), (-1, -1), 1, colors.grey),
            ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#f0f0f0")]),
        ]))
        return table

    def _support_paragraphs(self, intro: str) -> List:
        lines = [f"<b>{_esc(intro)}</b>"]
        for resource in SUPPORT_RESOURCES:
            contact = f": {_esc(resource['contact'])}" if resource.get("contact") else ""
            url = f" ({_esc(resource['url'].replace('https://', '').replace('http://', ''))})" if resource.get("url") else ""
            lines.append(f"&bull; <b>{_esc(resource['name'])}</b> [{_esc(resource.get('region', ''))}]{contact}{url} "
                         f"&ndash; {_esc(resource.get('description', ''))}")
        return [Paragraph("<br/>".join(lines), self.styles["Normal"])]

    def _crisis_callout(self) -> Paragraph:
        return Paragraph(
            "<b>You are not alone.</b> Some of your messages in this period mention thoughts of hurting yourself "
            "or not wanting to live. Please reach out to someone you trust or a helpline today. In India: "
            "<b>Tele-MANAS 14416</b> (free, 24/7) or <b>iCall 9152987821</b>. In an emergency call <b>112</b>. "
            "Other countries: <b>findahelpline.com</b>.",
            self.styles["Callout"],
        )

    def _recommendation_block(self, index: int, rec: Dict, clinical: bool = False) -> KeepTogether:
        priority = str(rec.get("priority") or "medium").lower()
        color = PRIORITY_COLORS.get(priority, colors.blue)
        title = _esc(rec.get("title", "Recommendation"))
        if clinical:
            header = f"<b>{index}. {title}</b> ({_esc(rec.get('category', 'general'))})"
            body_style = self.styles["Clinical"]
        else:
            header = (f"<b>{index}. {title}</b> <font color='{color.hexval()}'>"
                      f"[{_esc(priority.capitalize())} priority]</font>")
            body_style = self.styles["Recommendation"]
        parts = [Paragraph(header, self.styles["Normal"]), Paragraph(_esc(rec.get("description", "")), body_style)]
        link = rec.get("external_url")
        if link:
            parts.append(Paragraph(f"<font size='8' color='#555555'>Learn more: {_esc(link)}</font>", body_style))
        parts.append(Spacer(1, 0.12 * inch))
        return KeepTogether(parts)

    def _build(self, story: List, report_type: str, generated_on: str, top_margin=inch, bottom_margin=inch) -> io.BytesIO:
        buffer = io.BytesIO()
        doc = SimpleDocTemplate(buffer, pagesize=letter, topMargin=top_margin, bottomMargin=bottom_margin,
                                title=f"Mental Health {report_type}", author="Health Peek")
        decorate = lambda c, d: self._add_header_footer(c, d, report_type, generated_on)  # noqa: E731
        doc.build(story, onFirstPage=decorate, onLaterPages=decorate)
        buffer.seek(0)
        return buffer

    @staticmethod
    def _generated_on(user_info: Dict) -> str:
        offset = int(user_info.get("tz_offset") or 0)
        local_now = datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(minutes=offset)
        return local_now.strftime("%d %B %Y")

    # ── Personal report ───────────────────────────────────────────────────

    def _build_personal_report(self, user_info: Dict, analyses: List[Dict], recommendations: List[Dict]) -> io.BytesIO:
        tz_offset = int(user_info.get("tz_offset") or 0)
        stats = self._calculate_statistics(analyses, tz_offset)
        generated_on = self._generated_on(user_info)
        total = stats["total_analyses"]
        dist = stats["sentiment_distribution"]
        story: List = []

        story.append(Paragraph("Personal Mental Health Report", self.styles["ReportTitle"]))
        story.append(Spacer(1, 0.2 * inch))
        story.append(self._info_table([
            ["Name", user_info.get("name") or "User"],
            ["Report date", generated_on],
            ["Report period", self._period_text(stats, user_info)],
            ["Messages analysed", str(total)],
            ["Sources", self._sources_text(stats)],
        ]))
        story.append(Spacer(1, 0.3 * inch))

        if stats["crisis_messages"]:
            story.append(self._crisis_callout())

        story.append(Paragraph("About This Report", self.styles["SectionHeader"]))
        story.append(Paragraph(
            "This report summarises the emotional tone of the messages you analysed in Health Peek "
            "(typed messages, voice notes and your own messages from imported chats). It is meant to help you "
            "notice patterns and reflect on your wellbeing. It is generated automatically from text analysis and "
            "is <b>not a medical diagnosis</b>.",
            self.styles["Clinical"],
        ))

        story.append(Paragraph("At a Glance", self.styles["SectionHeader"]))
        trend_text = {
            "improving": "Your mood became more positive over the period.",
            "declining": "Your mood became more negative over the period.",
            "stable": "Your mood stayed fairly steady over the period.",
        }.get(stats["trend"], "")
        top = ", ".join(e for e, _ in stats["emotion_counts"].most_common(3))
        glance = (
            f"Across {_count(total, 'message')}, {_pct(dist['positive'], total):.0f}% were positive, "
            f"{_pct(dist['neutral'], total):.0f}% neutral and {_pct(dist['negative'], total):.0f}% negative. "
            f"Your average mood score was {stats['average_score']:+.2f} on a scale from -1 (very negative) "
            f"to +1 (very positive). {trend_text}"
        )
        if top:
            glance += f" The emotions that came up most were: {_esc(top)}."
        story.append(Paragraph(glance, self.styles["Clinical"]))

        mood_chart = self._create_mood_chart(analyses, tz_offset)
        if mood_chart:
            story.append(PageBreak())
            story.append(Paragraph("Your Mood Trends", self.styles["SectionHeader"]))
            story.append(self._image(mood_chart, 6.5 * inch))
            story.append(Spacer(1, 0.3 * inch))

        story.append(Paragraph("Emotional Summary", self.styles["SectionHeader"]))
        story.append(self._sentiment_table(stats))
        story.append(Spacer(1, 0.3 * inch))

        emotion_chart = self._create_emotion_distribution_chart(analyses)
        if emotion_chart:
            story.append(PageBreak())
            story.append(Paragraph("Emotion Distribution", self.styles["SectionHeader"]))
            story.append(self._image(emotion_chart, 5.5 * inch))
            story.append(Spacer(1, 0.3 * inch))

        activity_chart = self._create_activity_chart(analyses, tz_offset)
        if activity_chart:
            story.append(Paragraph("Your Analysis Activity", self.styles["SectionHeader"]))
            story.append(self._image(activity_chart, 6.5 * inch))
            story.append(Spacer(1, 0.3 * inch))

        if stats["patterns"]:
            story.append(Paragraph("Identified Patterns", self.styles["SectionHeader"]))
            for pattern in stats["patterns"]:
                story.append(Paragraph(f"&bull; {_esc(pattern)}", self.styles["Normal"]))
            story.append(Spacer(1, 0.3 * inch))

        if recommendations:
            story.append(PageBreak())
            story.append(Paragraph("Personalized Recommendations", self.styles["SectionHeader"]))
            story.append(Paragraph(
                "Based on your emotional patterns, here are evidence-based suggestions to support your wellbeing:",
                self.styles["Clinical"],
            ))
            story.append(Spacer(1, 0.1 * inch))
            for i, rec in enumerate(recommendations[:6], 1):
                story.append(self._recommendation_block(i, rec))

        story.append(Paragraph("General Wellness Tips", self.styles["SectionHeader"]))
        for tip in (
            "Practice mindfulness or slow breathing for 10-15 minutes a day to reduce stress.",
            "Keep a consistent sleep schedule of 7-9 hours per night.",
            "Move your body regularly - even a daily 20-minute walk helps mood and anxiety.",
            "Stay in touch with supportive friends and family.",
            "Journal to process emotions and notice what helps you feel better.",
            "Limit caffeine and alcohol, which affect mood and sleep.",
            "Reach out for professional help when things feel heavy - counselling works.",
        ):
            story.append(Paragraph(f"&bull; {tip}", self.styles["Normal"]))
            story.append(Spacer(1, 0.06 * inch))

        story.append(Paragraph("Support Resources", self.styles["SectionHeader"]))
        story.extend(self._support_paragraphs(
            "If you are struggling or having thoughts of self-harm, free and confidential help is available:"
        ))

        return self._build(story, "Personal Report", generated_on)

    # ── Clinical summary ──────────────────────────────────────────────────

    def _build_clinical_summary(self, user_info: Dict, analyses: List[Dict], recommendations: List[Dict]) -> io.BytesIO:
        tz_offset = int(user_info.get("tz_offset") or 0)
        stats = self._calculate_statistics(analyses, tz_offset)
        generated_on = self._generated_on(user_info)
        total = stats["total_analyses"]
        dist = stats["sentiment_distribution"]
        pos_pct = _pct(dist["positive"], total)
        neu_pct = _pct(dist["neutral"], total)
        neg_pct = _pct(dist["negative"], total)
        story: List = []

        story.append(Paragraph("Clinical Mental Health Summary", self.styles["ReportTitle"]))
        story.append(Spacer(1, 0.2 * inch))
        story.append(Paragraph("Patient Information", self.styles["SectionHeader"]))
        story.append(self._info_table([
            ["Name", user_info.get("name") or "Patient"],
            ["Patient ID", user_info.get("user_id", "N/A")],
            ["Report date", generated_on],
            ["Observation period", self._period_text(stats, user_info)],
            ["Data points", f"{total} ({self._sources_text(stats)})"],
        ]))
        story.append(Spacer(1, 0.3 * inch))

        story.append(Paragraph("Chief Concerns & Presenting Issues", self.styles["SectionHeader"]))
        if stats["risk_indicators"]:
            for indicator in stats["risk_indicators"]:
                level_color = colors.red if indicator["level"] == "High" else colors.orange
                story.append(Paragraph(
                    f"<font color='{level_color.hexval()}'><b>[{_esc(indicator['level'])}]</b></font> "
                    f"{_esc(indicator['description'])}",
                    self.styles["Clinical"],
                ))
        else:
            story.append(Paragraph("No significant risk indicators identified during the observation period.",
                                   self.styles["Clinical"]))

        story.append(Paragraph("Clinical Observations", self.styles["SectionHeader"]))
        story.append(Paragraph("<b>Mood Assessment:</b>", self.styles["Normal"]))
        story.append(Paragraph(
            f"Analysis of {_count(total, 'communication sample')} shows positive affect in {pos_pct:.1f}% of samples, "
            f"neutral affect in {neu_pct:.1f}% and negative affect in {neg_pct:.1f}%. Mean polarity score: "
            f"{stats['average_score']:+.2f} (range -1 to +1). Mean classifier confidence: "
            f"{stats['average_confidence'] * 100:.1f}%. Trend over the period: "
            f"{stats['trend'].replace('_', ' ')}.",
            self.styles["Clinical"],
        ))
        mood_chart = self._create_mood_chart(analyses, tz_offset)
        if mood_chart:
            story.append(self._image(mood_chart, 6.5 * inch))
            story.append(Spacer(1, 0.2 * inch))

        story.append(PageBreak())
        story.append(Paragraph("<b>Emotional Profile:</b>", self.styles["Normal"]))
        if stats["emotion_counts"]:
            top_emotions = stats["emotion_counts"].most_common(5)
            story.append(Paragraph(
                "Predominant emotional expressions: " + ", ".join(
                    f"{_esc(emotion)} ({_count(count, 'instance')})" for emotion, count in top_emotions),
                self.styles["Clinical"],
            ))
            emotion_chart = self._create_emotion_distribution_chart(analyses)
            if emotion_chart:
                story.append(self._image(emotion_chart, 5 * inch))
                story.append(Spacer(1, 0.2 * inch))
        else:
            story.append(Paragraph("No distinct emotional expressions detected (predominantly neutral content).",
                                   self.styles["Clinical"]))

        story.append(Paragraph("<b>Behavioral Patterns:</b>", self.styles["Normal"]))
        if stats["patterns"]:
            for pattern in stats["patterns"]:
                story.append(Paragraph(f"&bull; {_esc(pattern)}", self.styles["Clinical"]))
        else:
            story.append(Paragraph("No significant behavioral patterns identified.", self.styles["Clinical"]))

        activity_chart = self._create_activity_chart(analyses, tz_offset)
        if activity_chart:
            story.append(Paragraph("<b>Communication Activity Timeline:</b>", self.styles["Normal"]))
            story.append(self._image(activity_chart, 6.5 * inch))

        story.append(PageBreak())
        story.append(Paragraph("Clinical Impressions", self.styles["SectionHeader"]))
        days = stats["date_range"]["days"]
        story.append(Paragraph(
            f"Based on computational analysis of communication samples"
            f"{f' over a {days}-day period' if days else ''}, the following impressions are noted:",
            self.styles["Clinical"],
        ))
        impressions = []
        if stats["crisis_messages"]:
            impressions.append("Language consistent with possible suicidal ideation or self-harm was detected. "
                               "A direct risk assessment is recommended.")
        if neg_pct > 60:
            impressions.append("Predominantly negative affective presentation; further clinical evaluation of mood "
                               "is suggested.")
        elif neg_pct > 40:
            impressions.append("Elevated negative affect noted, warranting continued monitoring.")
        else:
            impressions.append("Generally stable emotional presentation with an appropriate range of affect.")
        emotional_messages = sum(stats["emotion_counts"].values())
        if emotional_messages >= 5:
            emotion, count = stats["emotion_counts"].most_common(1)[0]
            if count > emotional_messages * 0.5:
                impressions.append(f"Marked predominance of {_esc(emotion)} among emotional expressions.")
        if stats["trend"] == "declining":
            impressions.append("Mood polarity declined across the observation period.")
        elif stats["trend"] == "improving":
            impressions.append("Mood polarity improved across the observation period.")
        for impression in impressions:
            story.append(Paragraph(f"&bull; {impression}", self.styles["Clinical"]))

        story.append(Paragraph("Suggested Interventions", self.styles["SectionHeader"]))
        if recommendations:
            story.append(Paragraph("Evidence-based self-help interventions matched to the identified patterns:",
                                   self.styles["Clinical"]))
            for i, rec in enumerate(recommendations[:5], 1):
                story.append(self._recommendation_block(i, rec, clinical=True))
        else:
            story.append(Paragraph("No specific interventions suggested.", self.styles["Clinical"]))

        story.append(Paragraph("Follow-up Recommendations", self.styles["SectionHeader"]))
        followup = ["Continue monitoring communication patterns and emotional presentation."]
        if stats["crisis_messages"] or neg_pct > 40 or stats["concern_messages"]:
            followup += [
                "Consider a formal psychological assessment (e.g. PHQ-9 / GAD-7) given the observed negative affect.",
                "Regular therapeutic sessions may help address the identified patterns.",
                "Re-assess in 2-4 weeks to track progress.",
            ]
        else:
            followup.append("Routine re-assessment in 30-60 days or sooner if symptoms change.")
        for item in followup:
            story.append(Paragraph(f"&bull; {item}", self.styles["Clinical"]))

        story.append(Spacer(1, 0.3 * inch))
        story.append(Paragraph("Methodology & Disclaimer", self.styles["SectionHeader"]))
        story.append(Paragraph(
            "<b>This summary is generated by automated text analysis and is intended to supplement, not replace, "
            "professional clinical judgment.</b> Sentiment is scored with a lexicon- and rule-based model (VADER) "
            "extended for chat language, Hinglish and Indian languages; emotions and risk language are detected "
            "with curated lexicons and phrase patterns. Automated analysis can misread sarcasm, quotes, humour and "
            "context. Interpret these findings alongside a clinical interview, history and mental status "
            "examination. This tool does not provide diagnoses or treatment decisions.",
            self.styles["Clinical"],
        ))
        story.append(Spacer(1, 0.2 * inch))
        story.extend(self._support_paragraphs("Crisis and support resources:"))

        return self._build(story, "Clinical Summary", generated_on)

    # ── Data charts ───────────────────────────────────────────────────────

    def _build_data_charts_report(self, user_info: Dict, analyses: List[Dict]) -> io.BytesIO:
        tz_offset = int(user_info.get("tz_offset") or 0)
        stats = self._calculate_statistics(analyses, tz_offset)
        generated_on = self._generated_on(user_info)
        total = stats["total_analyses"]
        dist = stats["sentiment_distribution"]
        story: List = []

        story.append(Paragraph("Mental Health Data Analysis Charts", self.styles["ReportTitle"]))
        story.append(Paragraph(f"Generated: {generated_on}", self.styles["Footer"]))
        story.append(Paragraph(_esc(self._period_text(stats, user_info)), self.styles["Footer"]))
        story.append(Paragraph(f"Total data points: {total}", self.styles["Footer"]))
        story.append(Spacer(1, 0.4 * inch))

        story.append(Paragraph("1. Mood Trends Over Time", self.styles["SectionHeader"]))
        mood_chart = self._create_mood_chart(analyses, tz_offset)
        story.append(self._image(mood_chart, 7 * inch) if mood_chart
                     else Paragraph("Not enough dated data for this chart.", self.styles["Clinical"]))

        story.append(PageBreak())
        story.append(Paragraph("2. Emotion Distribution Analysis", self.styles["SectionHeader"]))
        emotion_chart = self._create_emotion_distribution_chart(analyses)
        story.append(self._image(emotion_chart, 5.5 * inch) if emotion_chart
                     else Paragraph("No distinct emotions detected in this period.", self.styles["Clinical"]))

        story.append(PageBreak())
        story.append(Paragraph("3. Analysis Activity", self.styles["SectionHeader"]))
        activity_chart = self._create_activity_chart(analyses, tz_offset)
        story.append(self._image(activity_chart, 7 * inch) if activity_chart
                     else Paragraph("Not enough dated data for this chart.", self.styles["Clinical"]))

        story.append(PageBreak())
        story.append(Paragraph("4. Statistical Summary", self.styles["SectionHeader"]))
        rng = stats["date_range"]
        stats_data = [
            ["Total analyses", str(total)],
            ["Date range", f"{_fmt_date(rng['start'])} to {_fmt_date(rng['end'])} ({_count(rng['days'], 'day')})"
             if rng["start"] else "N/A"],
            ["Positive messages", f"{dist['positive']} ({_pct(dist['positive'], total):.1f}%)"],
            ["Neutral messages", f"{dist['neutral']} ({_pct(dist['neutral'], total):.1f}%)"],
            ["Negative messages", f"{dist['negative']} ({_pct(dist['negative'], total):.1f}%)"],
            ["Average mood score", f"{stats['average_score']:+.2f} (-1 to +1)"],
            ["Average confidence", f"{stats['average_confidence'] * 100:.1f}%"],
            ["Trend", stats["trend"].replace("_", " ").capitalize()],
            ["Risk indicators", str(len(stats["risk_indicators"]))],
            ["Sources", self._sources_text(stats)],
        ]
        header_row = [Paragraph("<font color='white'><b>Metric</b></font>", self.styles["Cell"]),
                      Paragraph("<font color='white'><b>Value</b></font>", self.styles["Cell"])]
        stats_table = Table(
            [header_row] + [[Paragraph(_esc(a), self.styles["Cell"]), Paragraph(_esc(b), self.styles["Cell"])]
                            for a, b in stats_data],
            colWidths=[2.5 * inch, 4 * inch],
        )
        stats_table.setStyle(TableStyle([
            ("BACKGROUND", (0, 0), (-1, 0), HEADER_BLUE),
            ("GRID", (0, 0), (-1, -1), 1, colors.grey),
            ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#f0f0f0")]),
            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ]))
        story.append(stats_table)

        if stats["emotion_counts"]:
            story.append(Spacer(1, 0.3 * inch))
            story.append(Paragraph("5. Top Emotions", self.styles["SectionHeader"]))
            emotional_messages = sum(stats["emotion_counts"].values())
            for emotion, count in stats["emotion_counts"].most_common(8):
                story.append(Paragraph(
                    f"&bull; {_esc(emotion.capitalize())}: {_count(count, 'message')} "
                    f"({_pct(count, emotional_messages):.0f}%)",
                    self.styles["Normal"],
                ))

        return self._build(story, "Data Charts", generated_on, top_margin=0.75 * inch, bottom_margin=0.75 * inch)

    # ── Public async API ──────────────────────────────────────────────────

    def _locked(self, fn, *args):
        with self._lock:
            return fn(*args)

    async def generate_personal_report(self, user_info: Dict[str, Any], analyses: List[Dict],
                                       recommendations: List[Dict]) -> io.BytesIO:
        """Generate Personal Mental Health Report for self-reflection"""
        return await asyncio.to_thread(self._locked, self._build_personal_report, user_info, analyses, recommendations)

    async def generate_clinical_summary(self, user_info: Dict[str, Any], analyses: List[Dict],
                                        recommendations: List[Dict]) -> io.BytesIO:
        """Generate Clinical Summary Report for healthcare providers"""
        return await asyncio.to_thread(self._locked, self._build_clinical_summary, user_info, analyses, recommendations)

    async def generate_data_charts_report(self, user_info: Dict[str, Any], analyses: List[Dict]) -> io.BytesIO:
        """Generate comprehensive data charts and visualizations report"""
        return await asyncio.to_thread(self._locked, self._build_data_charts_report, user_info, analyses)


# Singleton instance
report_generator = MentalHealthReportGenerator()
