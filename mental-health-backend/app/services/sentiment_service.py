"""
Sentiment Analysis Service — multilingual, free, CPU-light.

Supported languages
────────────────────
Indian       : Hindi (hi), Bengali (bn), Tamil (ta), Telugu (te), Marathi (mr),
               Gujarati (gu), Hinglish (hinglish)
International: English (en), Spanish (es), French (fr), German (de), Portuguese (pt),
               Arabic (ar), Russian (ru), Japanese (ja), Chinese (zh), Korean (ko),
               Italian (it), Dutch (nl), Turkish (tr), Polish (pl)

Analysis pipeline
─────────────────
1. Language auto-detection (or the caller-supplied code)
2. text_analysis.TextAnalysisEngine: VADER + mental-health/chat lexicons + Hinglish and
   Indic lexicons (negation/intensifier aware), lexicon emotions, crisis/risk detection.
   This is the production path (Render free tier: DISABLE_AI_MODELS=true).
3. Optional: when transformer models are enabled (DISABLE_AI_MODELS=false and enough RAM),
   English sentiment/emotions come from the HuggingFace models; risk detection always
   comes from the engine.
4. Emoji sentiment is reported separately (emoji_analysis).
"""

import asyncio
import logging
import os
import re
from functools import lru_cache
from typing import Dict, Optional, Tuple

import emoji

from .language_service import language_service
from .text_analysis import text_engine

logger = logging.getLogger(__name__)

EMOJI_CACHE_MAX_CHARS = 500

POSITIVE_EMOJIS = {
    "😊": 0.8, "😄": 0.9, "😃": 0.8, "😀": 0.7, "🙂": 0.6, "😉": 0.7, "😂": 0.8, "🤣": 0.8,
    "😍": 0.9, "🥰": 0.9, "😘": 0.8, "😗": 0.7, "☺️": 0.8, "🤗": 0.8, "🙏": 0.6, "🫶": 0.9,
    "🤩": 0.9, "😇": 0.8, "😋": 0.7, "😎": 0.8, "🥳": 0.9, "🎉": 0.8, "😌": 0.6,
    "❤️": 0.9, "❤": 0.9, "💕": 0.8, "💖": 0.9, "💗": 0.8, "🌟": 0.7, "✨": 0.7,
    "👍": 0.7, "👏": 0.8, "🙌": 0.8, "💪": 0.7, "🔥": 0.6, "💯": 0.8,
}
NEGATIVE_EMOJIS = {
    "😢": 0.8, "😭": 0.8, "😔": 0.7, "😞": 0.7, "😟": 0.6, "😕": 0.6,
    "☹️": 0.7, "🙁": 0.6, "😤": 0.7, "😠": 0.8, "😡": 0.9, "🤬": 0.9,
    "😰": 0.8, "😨": 0.8, "😱": 0.8, "😖": 0.7, "😣": 0.7, "😫": 0.8,
    "😩": 0.8, "🥺": 0.6, "😪": 0.6, "🤒": 0.7, "🤕": 0.7,
    "💔": 0.9, "😿": 0.8, "👎": 0.7, "😵": 0.7, "😓": 0.7,
}


class SentimentAnalysisService:

    def __init__(self):
        # Optional English transformer models (disabled on the free tier)
        self.sentiment_analyzer = None
        self.emotion_analyzer = None
        self.is_initialized = False

    # ── Initialisation ────────────────────────────────────────────────────────

    async def initialize(self):
        """Load the optional English transformer models (only when DISABLE_AI_MODELS=false)."""
        if self.is_initialized:
            return
        try:
            logger.info("Initialising English AI sentiment models…")
            # Imported lazily so torch/transformers stay out of boot when models are disabled
            from transformers import pipeline
            self.emotion_analyzer = await asyncio.to_thread(
                pipeline, "text-classification",
                model="j-hartmann/emotion-english-distilroberta-base", framework="pt",
            )
            self.sentiment_analyzer = await asyncio.to_thread(
                pipeline, "sentiment-analysis",
                model="cardiffnlp/twitter-roberta-base-sentiment-latest", framework="pt",
            )
            self.is_initialized = True
            logger.info("English AI models initialised successfully")
        except Exception as e:
            logger.warning(f"Transformer models unavailable, using the lexicon engine: {e}")

    @property
    def engine_name(self) -> str:
        return "transformers+lexicon" if self.is_initialized else "vader+lexicon"

    # ── Preprocessing ─────────────────────────────────────────────────────────

    def preprocess_text(self, text: str) -> str:
        """Clean and normalise text before analysis."""
        text = re.sub(r"\s+", " ", (text or "").strip())
        text = re.sub(r"https?://\S+", "", text)
        text = re.sub(r"[!]{3,}", "!!!", text)
        text = re.sub(r"[?]{3,}", "???", text)
        text = re.sub(r"[.]{3,}", "...", text)
        return text

    # ── Emoji sentiment ───────────────────────────────────────────────────────

    def analyze_emoji_sentiment(self, text: str) -> Tuple[str, float]:
        """Sentiment carried by emojis alone (language-agnostic)."""
        text = text or ""
        # Only short texts are cached: whole chat messages could otherwise pin megabytes in memory
        if len(text) <= EMOJI_CACHE_MAX_CHARS:
            return self._cached_emoji_sentiment(text)
        return self._emoji_sentiment(text)

    @lru_cache(maxsize=2048)
    def _cached_emoji_sentiment(self, text: str) -> Tuple[str, float]:
        return self._emoji_sentiment(text)

    @staticmethod
    def _emoji_sentiment(text: str) -> Tuple[str, float]:
        emojis = emoji.emoji_list(text)
        if not emojis:
            return "neutral", 0.0

        total_weight = pos_weight = neg_weight = 0.0
        for ei in emojis:
            ch = ei["emoji"]
            if ch in POSITIVE_EMOJIS:
                w = POSITIVE_EMOJIS[ch]
                pos_weight += w
                total_weight += w
            elif ch in NEGATIVE_EMOJIS:
                w = NEGATIVE_EMOJIS[ch]
                neg_weight += w
                total_weight += w

        if total_weight == 0:
            return "neutral", 0.0
        p_ratio = pos_weight / total_weight
        n_ratio = neg_weight / total_weight
        if p_ratio > n_ratio:
            return "positive", round(p_ratio, 3)
        if n_ratio > p_ratio:
            return "negative", round(n_ratio, 3)
        return "neutral", 0.5

    # ── Main API ──────────────────────────────────────────────────────────────

    def resolve_language(self, text: str, language: Optional[str] = None) -> str:
        if language and language_service.is_supported(language):
            return language
        lang, _ = language_service.detect_language(text)
        return lang

    def analyze_text(self, text: str, language: Optional[str] = None) -> Dict:
        """
        Synchronous full analysis (safe to call from worker threads).

        Returns dict with sentiment, confidence, emotions, scores, compound, risk,
        language, emoji_analysis and support_resources.
        """
        lang = self.resolve_language(text, language)
        result = dict(text_engine.analyze(text, lang))

        if self.is_initialized and lang == "en":
            self._apply_transformers(self.preprocess_text(text), result)

        emoji_sentiment, emoji_confidence = self.analyze_emoji_sentiment(text or "")
        result["emoji_analysis"] = (
            {"sentiment": emoji_sentiment, "confidence": emoji_confidence}
            if emoji_sentiment != "neutral" else None
        )
        result["support_resources"] = text_engine.resources_for(result["risk"]["level"])
        return result

    def _apply_transformers(self, processed: str, result: Dict) -> None:
        """Use the optional transformer models for English sentiment/emotions (risk stays lexicon based)."""
        try:
            sentiment_results = self.sentiment_analyzer(processed[:512]) if self.sentiment_analyzer else None
            emotion_results = self.emotion_analyzer(processed[:512], top_k=None) if self.emotion_analyzer else None
            if sentiment_results:
                label = sentiment_results[0]["label"].lower()
                score = float(sentiment_results[0]["score"])
                sentiment = "positive" if "pos" in label else "negative" if "neg" in label else "neutral"
                if result["risk"]["level"] in ("moderate", "high"):
                    sentiment, score = "negative", max(score, 0.75)
                result["sentiment"] = sentiment
                result["confidence"] = round(min(score, 0.98), 4)
            if emotion_results:
                rows = emotion_results[0] if isinstance(emotion_results[0], list) else emotion_results
                emotions = {r["label"].lower(): round(float(r["score"]), 3) for r in rows if r["score"] >= 0.05}
                if emotions:
                    result["emotions"] = emotions
        except Exception as e:  # never fail an analysis because of the optional models
            logger.warning(f"Transformer inference failed, keeping lexicon result: {e}")

    async def analyze_full(self, text: str, language: Optional[str] = None) -> Dict:
        if self.is_initialized:
            # Transformer inference is CPU heavy: keep the event loop responsive
            return await asyncio.to_thread(self.analyze_text, text, language)
        return self.analyze_text(text, language)

    async def analyze_sentiment(
        self, text: str, language: Optional[str] = None
    ) -> Tuple[str, float, Dict]:
        """Backward-compatible API: (sentiment, confidence, emotions)."""
        result = await self.analyze_full(text, language)
        return result["sentiment"], result["confidence"], result["emotions"]


# ── Singleton ──────────────────────────────────────────────────────────────────
sentiment_service = SentimentAnalysisService()

if os.getenv("DISABLE_AI_MODELS", "false").lower() == "true":
    logger.info("Sentiment engine: VADER + lexicons (transformer models disabled)")
