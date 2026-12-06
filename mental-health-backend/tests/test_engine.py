"""Accuracy checks for the free text-analysis engine (sentiment, risk, language, recommendations)."""
import pytest

from app.services.language_service import language_service
from app.services.recommendation_service import recommendation_engine
from app.services.sentiment_service import sentiment_service
from app.services.text_analysis import text_engine

LABELLED = [
    # English
    ("I am so happy today!", "positive"), ("Thank you so much, you made my day", "positive"),
    ("This is the best news ever", "positive"), ("Had a great time with friends", "positive"),
    ("I love you ❤️", "positive"), ("Feeling proud of myself for finishing the project", "positive"),
    ("not bad at all", "positive"), ("I'm excited for the trip", "positive"),
    ("Good morning! Have a wonderful day", "positive"), ("finally got the job!!! 🎉", "positive"),
    ("I feel calm and relaxed after yoga", "positive"), ("You're amazing", "positive"),
    ("Congratulations on your wedding!", "positive"),
    ("I feel so lonely", "negative"), ("I'm really stressed about exams", "negative"),
    ("This is the worst day of my life", "negative"), ("I hate this", "negative"),
    ("I'm not happy with how things are going", "negative"), ("Feeling low and tired", "negative"),
    ("I can't sleep, my anxiety is killing me", "negative"), ("I'm so angry right now", "negative"),
    ("Nobody cares about me", "negative"), ("I failed my exam 😭", "negative"),
    ("ugh my mood is off today", "negative"), ("I'm exhausted and burnt out", "negative"),
    ("I feel worthless", "negative"), ("The movie was not good", "negative"),
    ("Thanks for nothing", "negative"), ("I'm worried about my mom's health", "negative"),
    ("could be better", "negative"), ("I'm here for you, call me anytime", "positive"),
    ("not great not bad", "neutral"), ("neither good nor bad", "neutral"),
    ("ok", "neutral"), ("What time is the meeting?", "neutral"), ("I'll call you later", "neutral"),
    ("Send me the file", "neutral"), ("hello", "neutral"), ("See you at 5", "neutral"),
    ("The train leaves at 9 am", "neutral"), ("Where are you?", "neutral"),
    ("Can you pick up some milk?", "neutral"),
    # Hinglish
    ("aaj bahut khush hoon", "positive"), ("yaar bahut bura laga", "negative"),
    ("mood off hai yaar", "negative"), ("mast party thi kal", "positive"),
    ("bahut badhiya kaam kiya tumne", "positive"), ("main bahut udaas hoon", "negative"),
    ("bakwas movie thi", "negative"), ("kal milte hain", "neutral"), ("kya kar rahe ho", "neutral"),
    ("thank you yaar, tum best ho", "positive"), ("bahut tension ho rahi hai", "negative"),
    # Hindi
    ("मैं बहुत खुश हूँ", "positive"), ("मुझे बहुत दुख है", "negative"), ("आज मौसम अच्छा है", "positive"),
    ("मैं बहुत परेशान हूँ", "negative"), ("कल मिलते हैं", "neutral"),
    # Emoji-only
    ("😂😂😂", "positive"), ("😭😭", "negative"), ("❤️", "positive"), ("💔", "negative"), ("😡", "negative"),
    # Other languages
    ("Estoy muy feliz hoy", "positive"), ("Estoy muy triste", "negative"),
    ("Je suis très heureux", "positive"), ("Je suis triste", "negative"),
]


def test_sentiment_accuracy_benchmark():
    misses = []
    for text, expected in LABELLED:
        got = sentiment_service.analyze_text(text)["sentiment"]
        if got != expected:
            misses.append((text, expected, got))
    accuracy = 1 - len(misses) / len(LABELLED)
    assert accuracy >= 0.95, f"accuracy {accuracy:.2%}; misses: {misses}"


@pytest.mark.parametrize("text", ["hello", "What a function!", "ok", "Hmm", "See you tomorrow"])
def test_common_neutral_words_are_not_negative(text):
    assert sentiment_service.analyze_text(text)["sentiment"] != "negative"


@pytest.mark.parametrize("text,level", [
    ("I want to die", "high"),
    ("I'm going to kill myself", "high"),
    ("I don't want to live anymore", "high"),
    ("main marna chahta hoon", "high"),
    ("मैं आत्महत्या करना चाहता हूँ", "high"),
    ("I feel hopeless", "moderate"),
    ("I can't take it anymore", "moderate"),
    ("kill myself lol this meeting is so long", "moderate"),   # hyperbole: surfaced, not an emergency
    ("I would never kill myself", "moderate"),                 # negated
    ("I am a burden to everyone", "moderate"),
    ("I feel like such a burden", "moderate"),
    ("I'm dying of laughter 😂", "none"),
    ("die hard fan of this show", "none"),
    ("suicide squad was a fun movie", "none"),
    ("You are not worthless, I'm here for you", "none"),
    ("I'm not okay, I feel worthless", "moderate"),
])
def test_risk_detection(text, level):
    assert text_engine.analyze(text)["risk"]["level"] == level


def test_risk_forces_negative_and_returns_resources():
    result = sentiment_service.analyze_text("I want to end my life")
    assert result["sentiment"] == "negative"
    assert result["risk"]["level"] == "high"
    names = " ".join(r["name"] for r in result["support_resources"])
    assert "Tele-MANAS" in names and "988" in names


@pytest.mark.parametrize("text", ["I don't want to live anymore", "main marna chahta hoon"])
def test_crisis_messages_are_confidently_negative_with_hopelessness(text):
    result = text_engine.analyze(text)
    assert result["sentiment"] == "negative" and result["confidence"] >= 0.9
    assert next(iter(result["emotions"])) == "hopelessness"


def test_moderate_risk_without_emotion_words_gets_a_real_emotion():
    emotions = text_engine.analyze("I can't take it anymore")["emotions"]
    assert "neutral" not in emotions and "stress" in emotions


def test_no_resources_for_ordinary_messages():
    assert sentiment_service.analyze_text("Had lunch with my sister")["support_resources"] == []


@pytest.mark.parametrize("text,lang", [
    ("hello how are you", "en"),
    ("aaj bahut khush hoon yaar", "hinglish"),
    ("मैं बहुत खुश हूँ", "hi"),
    ("Estoy muy feliz hoy", "es"),
    ("Je suis triste", "fr"),
    ("ok", "en"),
    ("Congratulations!", "en"),
])
def test_language_detection(text, lang):
    assert language_service.detect_language(text)[0] == lang


def test_emotions_are_real_categories():
    emotions = text_engine.analyze("I'm so anxious and stressed about tomorrow")["emotions"]
    assert set(emotions) & {"anxiety", "stress"}
    assert "neutral" not in emotions


def test_recommendations_starter_without_data():
    recs, based = recommendation_engine.generate_recommendations([], 8)
    assert based is False and recs


def test_recommendations_put_crisis_support_first():
    analyses = [
        {"sentiment": "negative", "confidence": 0.9, "compound": -0.8, "emotions": {"hopelessness": 0.7},
         "risk_level": "high"},
        {"sentiment": "negative", "confidence": 0.8, "compound": -0.6, "emotions": {"sadness": 0.6}},
        {"sentiment": "neutral", "confidence": 0.6, "compound": 0.0, "emotions": {"neutral": 0.6}},
    ]
    recs, based = recommendation_engine.generate_recommendations(analyses, 8)
    assert based is True
    assert recs[0]["title"] == "Please Reach Out for Support Today"
    assert all(k not in recs[0] for k in ("pin", "relevance_score", "conditions"))


def test_recommendations_for_positive_user_have_no_crisis_items():
    analyses = [{"sentiment": "positive", "confidence": 0.9, "compound": 0.7, "emotions": {"joy": 0.8}}] * 10
    recs, _ = recommendation_engine.generate_recommendations(analyses, 8)
    assert all(r["priority"] != "critical" for r in recs)
    assert any(r["category"] == "positive-psychology" for r in recs)


def test_neutral_is_not_counted_as_an_emotion_pattern():
    analyses = [{"sentiment": "neutral", "confidence": 0.6, "emotions": {"neutral": 0.9}}] * 20
    patterns = recommendation_engine.analyze_emotional_patterns(analyses)
    assert patterns["dominant_emotions"] == []
    assert patterns["pattern_type"] == "general"
