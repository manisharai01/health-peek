"""
Mental Health Recommendation Service
Provides evidence-based, personalized mental health recommendations based on the user's
emotional patterns (sentiment balance, emotion mix, trend and crisis language).
"""

from typing import List, Dict, Tuple
from collections import Counter
import logging

logger = logging.getLogger(__name__)

# Emotion groups (names match TextAnalysisEngine's emotion categories)
DEPRESSIVE_EMOTIONS = {"sadness", "grief", "loneliness", "hopelessness", "guilt", "disappointment"}
ANXIETY_EMOTIONS = {"anxiety", "fear", "stress", "panic", "worry", "nervousness"}
ANGER_EMOTIONS = {"anger", "disgust", "frustration", "annoyance", "rage"}
POSITIVE_EMOTIONS = {"joy", "love", "gratitude", "optimism", "excitement", "pride", "calm"}

SENTIMENT_VALUE = {"positive": 1.0, "negative": -1.0, "neutral": 0.0}


def _score_of(analysis: Dict) -> float:
    """Polarity in -1..1: VADER compound when stored, else the label weighted by confidence."""
    compound = analysis.get("compound")
    if isinstance(compound, (int, float)):
        return float(compound)
    confidence = analysis.get("confidence")
    confidence = float(confidence) if isinstance(confidence, (int, float)) else 0.5
    return SENTIMENT_VALUE.get(analysis.get("sentiment"), 0.0) * confidence


class MentalHealthKnowledgeBase:
    """
    Evidence-based mental health interventions mapped to emotional patterns
    Based on CBT, DBT, ACT, and other validated therapeutic approaches
    """

    INTERVENTIONS = {
        # Crisis language detected (self-harm / suicide). Always shown first.
        "crisis_support": [
            {
                "title": "Please Reach Out for Support Today",
                "description": "Some of your recent messages mention thoughts of hurting yourself or not wanting to live. "
                               "You deserve support right now, and talking to someone helps. In India, call Tele-MANAS on "
                               "14416 (free, 24/7) or iCall on 9152987821. In an emergency, call 112. Outside India, "
                               "findahelpline.com lists free helplines in your country.",
                "category": "crisis-support",
                "priority": "critical",
                "conditions": ["crisis_language"],
                "severity_threshold": 0.0,
                "external_url": "https://telemanas.mohfw.gov.in/",
                "pin": 0,
            },
            {
                "title": "Build a Safety Plan",
                "description": "Write down your warning signs, things that help you cope, people you can contact, how to make "
                               "your surroundings safer, and helpline numbers. Keep it somewhere easy to reach.",
                "category": "safety-planning",
                "priority": "critical",
                "conditions": ["crisis_language", "crisis_pattern"],
                "severity_threshold": 0.0,
                "external_url": "https://www.suicidesafetyplan.com/",
            },
        ],

        # High negative emotions (sadness, anxiety, fear, anger)
        "high_negative": [
            {
                "title": "Practice Cognitive Restructuring",
                "description": "Challenge negative thoughts by examining evidence for and against them. Ask yourself: 'Is this thought based on facts or feelings?' This CBT technique helps break patterns of negative thinking.",
                "category": "cognitive-behavioral",
                "priority": "high",
                "conditions": ["sadness", "anxiety", "fear", "guilt", "hopelessness"],
                "severity_threshold": 0.6,
                "blog_id": "cognitive-restructuring"
            },
            {
                "title": "Use the STOP Skill for Emotional Regulation",
                "description": "When overwhelmed: Stop what you're doing, Take a step back, Observe your thoughts and feelings, Proceed mindfully. This DBT technique prevents impulsive reactions to difficult emotions.",
                "category": "emotional-regulation",
                "priority": "high",
                "conditions": ["anger", "anxiety", "fear", "stress"],
                "severity_threshold": 0.5,
                "blog_id": "dbt-stop-skill"
            },
            {
                "title": "Progressive Muscle Relaxation",
                "description": "Systematically tense and relax different muscle groups to reduce physical anxiety. Start with your toes and work up to your head, holding tension for 5 seconds then releasing.",
                "category": "anxiety-management",
                "priority": "high",
                "conditions": ["anxiety", "fear", "stress", "nervousness"],
                "severity_threshold": 0.5,
                "blog_id": "progressive-muscle-relaxation"
            },
            {
                "title": "Behavioral Activation for Low Mood",
                "description": "Schedule and engage in activities you used to enjoy, even if you don't feel like it. Start small with achievable goals. Activity itself can improve mood through action, not motivation.",
                "category": "depression-treatment",
                "priority": "high",
                "conditions": ["sadness", "grief", "disappointment", "hopelessness", "loneliness"],
                "severity_threshold": 0.6,
                "blog_id": "behavioral-activation"
            },
            {
                "title": "Grounding Technique (5-4-3-2-1)",
                "description": "For anxiety or panic: Name 5 things you see, 4 you can touch, 3 you hear, 2 you smell, 1 you taste. This anchors you to the present moment and reduces emotional overwhelm.",
                "category": "crisis-management",
                "priority": "critical",
                "conditions": ["anxiety", "fear", "panic"],
                "severity_threshold": 0.7,
                "blog_id": "grounding-5-4-3-2-1"
            },
        ],

        # Persistent negative patterns
        "chronic_negative": [
            {
                "title": "Consider Professional Mental Health Support",
                "description": "Your messages suggest you've been going through a hard time for a while. A counsellor or therapist can help with strategies that fit you. In India, iCall (9152987821) offers free counselling by trained professionals, and Tele-MANAS (14416) is free and available 24/7.",
                "category": "professional-help",
                "priority": "critical",
                "conditions": ["persistent_negative", "hopelessness"],
                "severity_threshold": 0.5,
                "external_url": "https://icallhelpline.org/"
            },
            {
                "title": "Check In on Persistent Low Mood",
                "description": "Feeling low most days for two weeks or more can be a sign of depression, which is common and treatable. Learn the signs, and consider talking to a doctor or counsellor about how you've been feeling.",
                "category": "crisis-support",
                "priority": "critical",
                "conditions": ["chronic_sadness"],
                "severity_threshold": 0.6,
                "external_url": "https://www.nhs.uk/mental-health/conditions/depression-in-adults/overview/"
            },
            {
                "title": "Build a Safety Plan",
                "description": "Write down your warning signs, things that help you cope, people you can contact, how to make your surroundings safer, and helpline numbers. Keep it somewhere easy to reach.",
                "category": "safety-planning",
                "priority": "critical",
                "conditions": ["crisis_pattern"],
                "severity_threshold": 0.7,
                "external_url": "https://www.suicidesafetyplan.com/"
            },
        ],

        # Mixed emotions (both positive and negative)
        "mixed_emotions": [
            {
                "title": "Practice Radical Acceptance",
                "description": "Acknowledge and accept reality as it is, without judgment. This doesn't mean approval, but reducing suffering by accepting what you cannot change while working on what you can.",
                "category": "acceptance-commitment",
                "priority": "medium",
                "conditions": ["mixed", "confusion", "ambivalence"],
                "severity_threshold": 0.4,
                "external_url": "https://www.verywellmind.com/what-is-radical-acceptance-5120614"
            },
            {
                "title": "Dialectical Thinking Exercises",
                "description": "Practice holding two truths simultaneously: 'I'm struggling AND I'm doing my best.' This DBT principle helps navigate complex emotions without black-and-white thinking.",
                "category": "dialectical-behavioral",
                "priority": "medium",
                "conditions": ["mixed", "confusion"],
                "severity_threshold": 0.4,
                "external_url": "https://dialecticalbehaviortherapy.com/mindfulness/"
            },
            {
                "title": "Values Clarification Exercise",
                "description": "Identify your core values (e.g., connection, growth, creativity). Rate how your recent actions align with these values. Use this to guide decisions toward meaningful activities.",
                "category": "values-based",
                "priority": "medium",
                "conditions": ["mixed", "uncertainty"],
                "severity_threshold": 0.3,
                "external_url": "https://www.therapistaid.com/therapy-worksheet/values-clarification"
            },
        ],

        # Positive emotions (maintain and enhance)
        "positive": [
            {
                "title": "Gratitude Journaling",
                "description": "Write down 3 specific things you're grateful for each day, including why. Research shows this practice significantly boosts wellbeing and resilience over time.",
                "category": "positive-psychology",
                "priority": "low",
                "conditions": ["joy", "gratitude", "happiness"],
                "severity_threshold": 0.3,
                "external_url": "https://positivepsychology.com/gratitude-journal/"
            },
            {
                "title": "Savor Positive Experiences",
                "description": "When something good happens, pause to fully experience it. Share it with others, replay it mentally, and celebrate small wins. This amplifies positive emotions and builds resilience.",
                "category": "positive-psychology",
                "priority": "low",
                "conditions": ["joy", "love", "pride", "excitement"],
                "severity_threshold": 0.3,
                "external_url": "https://www.psychologytoday.com/us/blog/click-here-happiness/201906/the-power-savoring"
            },
            {
                "title": "Build Social Connections",
                "description": "Your positive state is ideal for strengthening relationships. Reach out to friends, join community activities, or volunteer. Social connection is a key protective factor for mental health.",
                "category": "social-support",
                "priority": "low",
                "conditions": ["joy", "love", "excitement"],
                "severity_threshold": 0.3,
                "external_url": "https://www.helpguide.org/relationships/social-connection/social-support-for-stress-relief"
            },
            {
                "title": "Establish Routine Protective Practices",
                "description": "Maintain your mental wellness by establishing routines: regular sleep schedule, daily movement, healthy eating, and time for activities you enjoy. Prevention is key.",
                "category": "maintenance",
                "priority": "medium",
                "conditions": ["positive_stable"],
                "severity_threshold": 0.2,
                "external_url": "https://www.mentalhealth.org.uk/explore-mental-health/a-z-topics/physical-health-and-mental-health"
            },
        ],

        # General self-care and skill-building
        "general": [
            {
                "title": "Daily Mindfulness Practice",
                "description": "Spend 5-10 minutes daily observing your breath without judgment. Mindfulness reduces stress, improves emotional regulation, and increases self-awareness. Apps like Insight Timer are free.",
                "category": "mindfulness",
                "priority": "medium",
                "conditions": ["any"],
                "severity_threshold": 0.0,
                "blog_id": "mindfulness-meditation"
            },
            {
                "title": "Sleep Hygiene Optimization",
                "description": "Maintain consistent sleep/wake times, avoid screens 1hr before bed, keep room cool and dark. Poor sleep significantly worsens mental health symptoms.",
                "category": "lifestyle",
                "priority": "medium",
                "conditions": ["any"],
                "severity_threshold": 0.0,
                "external_url": "https://www.sleepfoundation.org/sleep-hygiene"
            },
            {
                "title": "Physical Exercise for Mental Health",
                "description": "Aim for 30 minutes of moderate activity most days. Regular exercise can lift mild-to-moderate low mood and reduce anxiety. Start small and build gradually.",
                "category": "lifestyle",
                "priority": "medium",
                "conditions": ["any"],
                "severity_threshold": 0.0,
                "external_url": "https://www.mentalhealth.org.uk/explore-mental-health/a-z-topics/physical-activity-and-mental-health"
            },
            {
                "title": "Emotion Tracking and Awareness",
                "description": "Continue monitoring your emotional patterns. Awareness is the first step in emotional regulation. Notice triggers, patterns, and what helps you feel better.",
                "category": "self-awareness",
                "priority": "low",
                "conditions": ["any"],
                "severity_threshold": 0.0,
                "external_url": "https://www.psychologytoday.com/us/blog/click-here-happiness/201711/emotional-awareness"
            },
            {
                "title": "Creative Expression for Processing Emotions",
                "description": "Engage in art, music, writing, or other creative activities. Creative expression provides a healthy outlet for processing complex emotions and reduces stress.",
                "category": "creative-therapy",
                "priority": "low",
                "conditions": ["any"],
                "severity_threshold": 0.0,
                "external_url": "https://www.verywellmind.com/what-is-art-therapy-2795755"
            },
        ],

        # Anxiety-specific interventions
        "anxiety_focused": [
            {
                "title": "Worry Time Technique",
                "description": "Schedule 15 minutes daily for worrying. When anxious thoughts arise outside this time, postpone them. This prevents rumination from taking over your day.",
                "category": "anxiety-management",
                "priority": "high",
                "conditions": ["anxiety", "worry"],
                "severity_threshold": 0.5,
                "external_url": "https://www.anxietycanada.com/articles/how-to-do-worry-time/"
            },
            {
                "title": "Exposure Hierarchy for Fears",
                "description": "List feared situations from least to most anxiety-provoking. Gradually expose yourself to them starting with the easiest. This evidence-based approach reduces avoidance.",
                "category": "exposure-therapy",
                "priority": "high",
                "conditions": ["anxiety", "fear"],
                "severity_threshold": 0.6,
                "external_url": "https://www.verywellmind.com/exposure-therapy-definition-techniques-and-efficacy-2797654"
            },
            {
                "title": "Box Breathing for Anxiety",
                "description": "Breathe in for 4 counts, hold 4, out 4, hold 4. Repeat for 5 minutes. This activates your parasympathetic nervous system, naturally reducing anxiety symptoms.",
                "category": "breathing-techniques",
                "priority": "high",
                "conditions": ["anxiety", "panic", "stress"],
                "severity_threshold": 0.5,
                "external_url": "https://www.healthline.com/health/box-breathing"
            },
        ],

        # Anger management
        "anger_management": [
            {
                "title": "Anger Iceberg Exploration",
                "description": "Anger often masks other emotions (hurt, fear, disappointment). Ask: 'What's beneath my anger?' Addressing root emotions leads to better resolution.",
                "category": "emotional-awareness",
                "priority": "high",
                "conditions": ["anger", "frustration", "annoyance"],
                "severity_threshold": 0.5,
                "external_url": "https://www.therapistaid.com/therapy-worksheet/anger-iceberg"
            },
            {
                "title": "Time-Out and Cool-Down Strategy",
                "description": "When anger rises, take a pre-agreed break (20-30 minutes). Use this time for physical activity or calming techniques, not rumination. Return when calmer.",
                "category": "anger-management",
                "priority": "high",
                "conditions": ["anger", "rage"],
                "severity_threshold": 0.6,
                "blog_id": "dbt-stop-skill"
            },
            {
                "title": "Assertive Communication Practice",
                "description": "Express needs using 'I' statements: 'I feel [emotion] when [situation] because [reason]. I need [request].' This reduces conflict while honoring your needs.",
                "category": "communication-skills",
                "priority": "medium",
                "conditions": ["anger", "frustration"],
                "severity_threshold": 0.4,
                "external_url": "https://www.verywellmind.com/learn-assertive-communication-in-five-simple-steps-3144969"
            },
        ],
    }

    # Added when a specific emotion makes up a large share of the user's emotional signal
    EMOTION_SPECIFIC = {
        "loneliness": [
            {
                "title": "Reconnect With Someone You Trust",
                "description": "Loneliness came up often in your messages. Send a message or call one person you feel safe with today, even briefly. Small, regular contact (a walk, a class, a hobby group) builds connection over time.",
                "category": "social-support",
                "priority": "high",
                "conditions": ["loneliness"],
                "severity_threshold": 0.0,
                "external_url": "https://www.mentalhealth.org.uk/explore-mental-health/a-z-topics/loneliness"
            },
        ],
        "stress": [
            {
                "title": "Reduce Stress in Small Steps",
                "description": "Stress showed up often in your messages. Break big tasks into small next steps, schedule short breaks, and say no to non-essential demands where you can.",
                "category": "stress-management",
                "priority": "high",
                "conditions": ["stress"],
                "severity_threshold": 0.0,
                "external_url": "https://www.nhs.uk/mental-health/self-help/guides-tools-and-activities/tips-to-reduce-stress/"
            },
        ],
        "grief": [
            {
                "title": "Give Yourself Room to Grieve",
                "description": "Grief has no fixed timeline. Let yourself feel it, lean on people close to you, and look after the basics (sleep, food, rest). Support groups and counsellors can help when it feels too heavy.",
                "category": "grief-support",
                "priority": "high",
                "conditions": ["grief"],
                "severity_threshold": 0.0,
                "external_url": "https://www.helpguide.org/mental-health/grief/coping-with-grief-and-loss"
            },
        ],
        "guilt": [
            {
                "title": "Practice Self-Compassion",
                "description": "Guilt and self-criticism appeared in your messages. Try talking to yourself the way you would talk to a good friend: acknowledge the mistake, remember everyone struggles, and choose one kind next step.",
                "category": "self-compassion",
                "priority": "medium",
                "conditions": ["guilt"],
                "severity_threshold": 0.0,
                "blog_id": "cognitive-restructuring"
            },
        ],
        "hopelessness": [
            {
                "title": "Consider Professional Mental Health Support",
                "description": "Your messages suggest you've been going through a hard time for a while. A counsellor or therapist can help with strategies that fit you. In India, iCall (9152987821) offers free counselling by trained professionals, and Tele-MANAS (14416) is free and available 24/7.",
                "category": "professional-help",
                "priority": "critical",
                "conditions": ["hopelessness"],
                "severity_threshold": 0.0,
                "external_url": "https://icallhelpline.org/"
            },
        ],
    }

    @classmethod
    def get_all_interventions(cls) -> List[Dict]:
        """Get all interventions flattened into a single list"""
        all_interventions = []
        for category_interventions in cls.INTERVENTIONS.values():
            all_interventions.extend(category_interventions)
        for category_interventions in cls.EMOTION_SPECIFIC.values():
            all_interventions.extend(category_interventions)
        return all_interventions


class RecommendationEngine:
    """
    Recommendation engine that analyzes the user's emotional history
    and provides personalized, evidence-based mental health suggestions
    """

    def __init__(self):
        self.knowledge_base = MentalHealthKnowledgeBase()

    def analyze_emotional_patterns(self, analyses: List[Dict]) -> Dict:
        """
        Analyze the user's emotional patterns from their analysis history (newest first).
        """
        if not analyses:
            return {
                "has_data": False,
                "pattern_type": "no_data",
                "dominant_emotions": [],
                "emotion_shares": {},
                "sentiment_trend": "neutral",
                "severity_score": 0.0,
                "negative_ratio": 0.0,
                "positive_ratio": 0.0,
                "neutral_ratio": 0.0,
                "mean_score": 0.0,
                "emotional_volatility": 0.0,
                "crisis_messages": 0,
                "concern_messages": 0,
                "total_analyses": 0,
            }

        emotion_weights: Counter = Counter()
        sentiments: List[str] = []
        scores: List[float] = []
        crisis_messages = 0
        concern_messages = 0

        for analysis in analyses:
            emotions = analysis.get("emotions")
            if isinstance(emotions, dict):
                for emotion, score in emotions.items():
                    name = str(emotion).lower()
                    # "neutral" is the absence of emotion, not an emotion pattern
                    if name == "neutral" or not isinstance(score, (int, float)):
                        continue
                    emotion_weights[name] += float(score)
            sentiment = analysis.get("sentiment") or "neutral"
            sentiments.append(sentiment)
            scores.append(_score_of(analysis))
            risk = analysis.get("risk_level") or (analysis.get("risk") or {}).get("level")
            if risk == "high":
                crisis_messages += 1
            elif risk == "moderate":
                concern_messages += 1

        total = len(analyses)
        total_weight = sum(emotion_weights.values())
        emotion_shares = {e: w / total_weight for e, w in emotion_weights.items()} if total_weight else {}
        dominant_emotions = [e for e, _ in emotion_weights.most_common(5)]

        sentiment_counter = Counter(sentiments)
        negative_ratio = sentiment_counter.get("negative", 0) / total
        positive_ratio = sentiment_counter.get("positive", 0) / total
        neutral_ratio = sentiment_counter.get("neutral", 0) / total
        mean_score = sum(scores) / total

        # Trend: most recent third vs the older two thirds (analyses are newest first)
        sentiment_trend = "stable"
        if total >= 6:
            cut = max(1, total // 3)
            recent, older = scores[:cut], scores[cut:]
            recent_negative = sentiments[:cut].count("negative") / cut
            delta = sum(recent) / len(recent) - sum(older) / len(older)
            if recent_negative > 0.6 or delta < -0.15:
                sentiment_trend = "declining"
            elif delta > 0.15:
                sentiment_trend = "improving"

        # Severity 0..1: how much of the recent signal is negative, how intense it is, and crisis language
        severity_score = negative_ratio * 1.2 + max(0.0, -mean_score) * 0.6
        if concern_messages:
            severity_score += min(0.3, 0.1 * concern_messages)
        if crisis_messages:
            severity_score += 0.5
        severity_score = min(1.0, severity_score)

        if total > 1:
            mean = sum(scores) / total
            volatility = (sum((x - mean) ** 2 for x in scores) / total) ** 0.5
        else:
            volatility = 0.0

        pattern_type = self._determine_pattern_type(
            emotion_shares, negative_ratio, positive_ratio, total, crisis_messages
        )

        return {
            "has_data": True,
            "pattern_type": pattern_type,
            "dominant_emotions": dominant_emotions,
            "emotion_shares": emotion_shares,
            "sentiment_trend": sentiment_trend,
            "severity_score": severity_score,
            "negative_ratio": negative_ratio,
            "positive_ratio": positive_ratio,
            "neutral_ratio": neutral_ratio,
            "mean_score": mean_score,
            "emotional_volatility": volatility,
            "crisis_messages": crisis_messages,
            "concern_messages": concern_messages,
            "total_analyses": total,
        }

    @staticmethod
    def _group_share(emotion_shares: Dict[str, float], group: set) -> float:
        return sum(share for emotion, share in emotion_shares.items() if emotion in group)

    def _determine_pattern_type(
        self,
        emotion_shares: Dict[str, float],
        negative_ratio: float,
        positive_ratio: float,
        total_analyses: int,
        crisis_messages: int = 0,
    ) -> str:
        """Determine the overall emotional pattern type"""
        depressive = self._group_share(emotion_shares, DEPRESSIVE_EMOTIONS)
        anxious = self._group_share(emotion_shares, ANXIETY_EMOTIONS)
        angry = self._group_share(emotion_shares, ANGER_EMOTIONS)
        polar = negative_ratio + positive_ratio

        if crisis_messages and negative_ratio >= 0.3:
            return "chronic_negative"
        if negative_ratio > 0.6 and depressive >= 0.4 and total_analyses >= 5:
            return "chronic_negative"
        if negative_ratio > 0.5 and total_analyses >= 3:
            return "high_negative"
        if anxious >= 0.35 and negative_ratio >= 0.2:
            return "anxiety_focused"
        if angry >= 0.35 and negative_ratio >= 0.2:
            return "anger_management"
        # Mixed: a real share of both positive and negative messages
        if negative_ratio >= 0.25 and positive_ratio >= 0.25:
            return "mixed_emotions"
        if 0.3 <= negative_ratio <= 0.5:
            return "mixed_emotions"
        if positive_ratio > 0.5 or (polar > 0 and positive_ratio / polar >= 0.75 and positive_ratio >= 0.3):
            return "positive"
        return "general"

    def generate_recommendations(
        self,
        analyses: List[Dict],
        max_suggestions: int = 8
    ) -> Tuple[List[Dict], bool]:
        """
        Generate personalized recommendations based on the user's analysis history

        Returns:
            Tuple of (list of recommendations, whether based on analysis)
        """
        if not analyses:
            return self._get_starter_suggestions(), False

        patterns = self.analyze_emotional_patterns(analyses)
        kb = self.knowledge_base.INTERVENTIONS
        recommendations: List[Dict] = []

        # 1. Crisis language always comes first
        if patterns["crisis_messages"]:
            recommendations.extend(self._score_interventions(kb["crisis_support"], patterns, bonus=10.0))

        # 2. Pattern-specific interventions
        pattern_type = patterns["pattern_type"]
        if pattern_type in kb and pattern_type != "general":
            recommendations.extend(self._score_interventions(kb[pattern_type], patterns))

        # 3. Emotion-specific additions for emotions that dominate the user's signal
        for emotion, share in patterns["emotion_shares"].items():
            if share >= 0.2 and emotion in self.knowledge_base.EMOTION_SPECIFIC:
                if emotion in POSITIVE_EMOTIONS:
                    continue
                if patterns["negative_ratio"] < 0.15 and emotion != "loneliness":
                    continue
                recommendations.extend(
                    self._score_interventions(self.knowledge_base.EMOTION_SPECIFIC[emotion], patterns, bonus=share)
                )

        # 4. General self-care
        recommendations.extend(self._score_interventions(kb["general"], patterns))

        # 5. Sort by priority, then relevance
        priority_order = {"critical": 0, "high": 1, "medium": 2, "low": 3}
        recommendations.sort(key=lambda x: (x.get("pin", 1), priority_order.get(x["priority"], 3),
                                            -x.get("relevance_score", 0)))

        # 6. De-duplicate and limit
        seen_titles = set()
        unique_recommendations = []
        for rec in recommendations:
            if rec["title"] in seen_titles:
                continue
            seen_titles.add(rec["title"])
            unique_recommendations.append(
                {k: v for k, v in rec.items()
                 if k not in ("relevance_score", "conditions", "severity_threshold", "pin")}
            )

        return unique_recommendations[:max_suggestions], True

    def _score_interventions(self, interventions: List[Dict], patterns: Dict, bonus: float = 0.0) -> List[Dict]:
        """Score interventions by relevance to the user's patterns"""
        scored = []
        dominant_emotions = patterns["dominant_emotions"]
        shares = patterns.get("emotion_shares", {})

        for intervention in interventions:
            score = bonus
            matched = False
            for condition in intervention.get("conditions", []):
                if condition == "any":
                    score += 0.2
                elif condition in dominant_emotions:
                    score += 0.5 + shares.get(condition, 0.0)
                    matched = True
                elif condition == "crisis_language" and patterns.get("crisis_messages"):
                    score += 2.0
                    matched = True
                elif condition == "persistent_negative" and patterns["pattern_type"] == "chronic_negative":
                    score += 1.0
                    matched = True
                elif condition == "chronic_sadness" and "sadness" in dominant_emotions:
                    score += 0.8
                    matched = True
                elif condition == "crisis_pattern" and patterns["severity_score"] > 0.7:
                    score += 1.0
                    matched = True
                elif condition == "positive_stable" and patterns["positive_ratio"] > 0.5:
                    score += 0.6
                    matched = True
                elif condition == "mixed" and patterns["pattern_type"] == "mixed_emotions":
                    score += 0.5
                    matched = True

            if patterns["severity_score"] >= intervention.get("severity_threshold", 0):
                score += 0.3
            if intervention["priority"] == "critical" and patterns["severity_score"] > 0.6:
                score += 0.5

            # Critical items (crisis lines, safety plans, professional help) are only shown when
            # something in the user's data actually points to them
            if intervention["priority"] == "critical" and not matched:
                continue
            if score > 0:
                intervention_copy = intervention.copy()
                intervention_copy["relevance_score"] = score
                scored.append(intervention_copy)

        return scored

    def _get_starter_suggestions(self) -> List[Dict]:
        """Starter suggestions for users with no analysis history"""
        return [
            {
                "title": "Welcome to Your Mental Health Journey",
                "description": "Start analyzing your messages to receive personalized, evidence-based mental health recommendations tailored to your emotional patterns.",
                "category": "getting-started",
                "priority": "low"
            },
            {
                "title": "Begin Emotion Tracking",
                "description": "Regular message analysis helps you identify patterns in your emotions. Self-awareness is the foundation of emotional wellbeing.",
                "category": "self-awareness",
                "priority": "low"
            },
            {
                "title": "Try a Daily Mindfulness Practice",
                "description": "Our recommendations are based on Cognitive Behavioral Therapy (CBT), Dialectical Behavior Therapy (DBT), and other evidence-based approaches. A good first step: 5 minutes of mindful breathing a day.",
                "category": "mindfulness",
                "priority": "low",
                "blog_id": "mindfulness-meditation"
            }
        ]


# Singleton instance
recommendation_engine = RecommendationEngine()
