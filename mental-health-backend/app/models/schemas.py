from pydantic import BaseModel, EmailStr, Field, field_validator
from typing import Annotated, Optional, List
from datetime import datetime
from bson import ObjectId

class PyObjectId(ObjectId):
    @classmethod
    def __get_validators__(cls):
        yield cls.validate

    @classmethod
    def validate(cls, v):
        if not ObjectId.is_valid(v):
            raise ValueError("Invalid objectid")
        return ObjectId(v)

    @classmethod
    def __modify_schema__(cls, field_schema):
        field_schema.update(type="string")

# Authentication Models
class UserCreate(BaseModel):
    email: EmailStr
    password: str = Field(..., min_length=6, max_length=128)
    full_name: Optional[str] = Field(None, max_length=100)
    profile_image: Optional[str] = None

class UserLogin(BaseModel):
    email: EmailStr
    password: str = Field(..., min_length=1, max_length=128)
    # Device tokens this browser or phone got from earlier sign-ins (see core/security.py)
    device_tokens: List[str] = Field(default_factory=list)

    @field_validator("device_tokens", mode="before")
    @classmethod
    def _keep_a_few(cls, value):
        """Never fail a sign-in over these: anything unexpected is just ignored."""
        if not isinstance(value, list):
            return []
        return [t for t in value if isinstance(t, str) and 0 < len(t) <= 1000][:5]

class UserResponse(BaseModel):
    id: str
    email: str
    full_name: Optional[str] = None
    profile_image: Optional[str] = None
    created_at: datetime
    is_active: bool = True
    is_admin: bool = False

class AccountDeleteRequest(BaseModel):
    password: str = Field(..., min_length=1, max_length=128)

class UserUpdate(BaseModel):
    full_name: Optional[str] = Field(None, max_length=100)
    profile_image: Optional[str] = None

class Token(BaseModel):
    access_token: str
    token_type: str

# Message Analysis Models
class MessageRequest(BaseModel):
    message: str = Field(..., min_length=1, max_length=5000)
    language: Optional[str] = Field(None, max_length=40)  # ISO language code: 'hi', 'es', 'hinglish', etc.

class BulkMessageRequest(BaseModel):
    messages: List[Annotated[str, Field(max_length=5000)]] = Field(..., min_length=1, max_length=50)
    language: Optional[str] = Field(None, max_length=40)  # ISO language code; applied to all messages

class AnalysisResponse(BaseModel):
    message: str
    sentiment: str
    confidence: float
    emotions: dict
    emoji_analysis: Optional[dict] = None
    timestamp: datetime
    analysis_id: Optional[str] = None
    language: Optional[str] = None
    scores: Optional[dict] = None             # positive / negative / neutral / compound
    risk: Optional[dict] = None               # level none|low|moderate|high, crisis, indicators, message
    support_resources: List[dict] = []        # helplines, only when risk is moderate or high

class BulkAnalysisResponse(BaseModel):
    results: List[AnalysisResponse]
    summary: dict
    total_processed: int

# Dashboard Models
class DashboardResponse(BaseModel):
    wellbeingScore: float
    riskLevel: str
    communicationFrequency: int               # messages analysed in the range (a count)
    description: str
    totalAnalyses: int
    averageConfidence: float
    sentimentDistribution: dict
    messagesPerDay: float = 0.0
    activeDays: int = 0
    trend: str = "insufficient_data"          # improving | declining | stable | insufficient_data
    topEmotions: List[dict] = []
    sourceBreakdown: dict = {}
    isEmpty: bool = False

class MoodTrendPoint(BaseModel):
    date: str                                 # user-local day, YYYY-MM-DD
    sentiment: str
    confidence: float
    count: int
    positive: int = 0
    negative: int = 0
    neutral: int = 0
    averageScore: float = 0.0

class MoodTrendsResponse(BaseModel):
    trends: List[MoodTrendPoint]
    timeRange: str
    totalDataPoints: int

class Suggestion(BaseModel):
    title: str
    description: str
    category: str
    priority: str
    blog_id: Optional[str] = None
    external_url: Optional[str] = None

class SuggestionsResponse(BaseModel):
    suggestions: List[Suggestion]
    basedOnAnalysis: bool

# Chat Import Models
class ChatImportRequest(BaseModel):
    content: str = Field(..., min_length=10)
    format_type: Optional[str] = Field(None, max_length=40)        # 'whatsapp', 'telegram', 'discord', 'generic'
    current_user_name: Optional[str] = Field(None, max_length=100)  # To identify "you" vs "other"
    language: Optional[str] = Field(None, max_length=40)           # Force language: 'hi', 'hinglish', 'es', …
    tz_offset: Optional[int] = Field(None, ge=-900, le=900)  # JS getTimezoneOffset() of the chat's phone

class ChatImportStartRequest(BaseModel):
    format_type: Optional[str] = Field(None, max_length=40)
    current_user_name: Optional[str] = Field(None, max_length=100)
    language: Optional[str] = Field(None, max_length=40)
    tz_offset: Optional[int] = Field(None, ge=-900, le=900)

class ChatPreviewRequest(BaseModel):
    content: str = Field(..., min_length=1)  # the first part of the export is enough
    format_type: Optional[str] = Field(None, max_length=40)

class ChatImportChunkRequest(BaseModel):
    index: int = Field(..., ge=0)            # parts must be uploaded in order, starting at 0
    content: str = Field(..., min_length=1)

class ChatMessage(BaseModel):
    timestamp: datetime
    sender: str
    message: str
    platform: str

class ChatAnalysisResponse(BaseModel):
    analysis_id: str
    participants: dict
    basic_stats: dict
    messaging_patterns: dict
    engagement_metrics: dict
    sentiment_analysis: dict
    red_flags: dict
    emoji_stats: dict
    time_analysis: dict
    language_info: dict         # detected language metadata
    conversation_period: dict
    total_messages_analyzed: int
    format_detected: str
    summary: Optional[dict] = None   # health_score, overall_health, your_name, saved_to_dashboard, insights…