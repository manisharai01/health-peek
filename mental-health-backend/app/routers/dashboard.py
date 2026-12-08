from fastapi import APIRouter, HTTPException, Depends, Query
from fastapi.responses import StreamingResponse
from ..models.schemas import DashboardResponse, MoodTrendsResponse, SuggestionsResponse, Suggestion
from ..services.analysis_service import analysis_service
from ..services.recommendation_service import recommendation_engine
from ..services.report_service import report_generator
from ..services.user_service import user_service
from ..core.rate_limit import dashboard_limiter, report_limiter
from ..core.security import get_current_user
from ..utils.serialization import json_safe, utcnow
import logging

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/dashboard", tags=["Dashboard"])

TIME_RANGE = "^(7d|30d|90d|all)$"
REPORT_LIMIT = 5000      # newest analyses included in a PDF report


def _per_user(limiter):
    """Rate-limit a route per signed-in user (each call reads up to thousands of analyses)."""
    async def check(current_user: dict = Depends(get_current_user)):
        limiter.check(current_user["user_id"])
    return [Depends(check)]


@router.get("/stats", response_model=DashboardResponse, dependencies=_per_user(dashboard_limiter))
async def get_dashboard_stats(
    time_range: str = Query("30d", pattern=TIME_RANGE),
    tz_offset: int = Query(0, ge=-900, le=900),
    current_user: dict = Depends(get_current_user)
):
    """Dashboard statistics (direct analyses, voice notes and your messages from imported chats)"""
    try:
        stats = await analysis_service.get_dashboard_data(current_user["user_id"], time_range, tz_offset)
        return DashboardResponse(**stats)
    except Exception as e:
        logger.error(f"Dashboard stats error: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail="Failed to get dashboard statistics")


@router.get("/mood-trends", response_model=MoodTrendsResponse, dependencies=_per_user(dashboard_limiter))
async def get_mood_trends(
    time_range: str = Query("30d", pattern=TIME_RANGE),
    tz_offset: int = Query(0, ge=-900, le=900),
    current_user: dict = Depends(get_current_user)
):
    """Daily mood trend in the user's local days"""
    try:
        trends = await analysis_service.get_mood_trends(current_user["user_id"], time_range, tz_offset)
        return MoodTrendsResponse(**trends)
    except Exception as e:
        logger.error(f"Mood trends error: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail="Failed to get mood trends")


@router.get("/suggestions", response_model=SuggestionsResponse, dependencies=_per_user(dashboard_limiter))
async def get_suggestions(current_user: dict = Depends(get_current_user)):
    """Personalized, evidence-based suggestions from your recent analyses and imported chat messages"""
    try:
        recent_analyses = await analysis_service.get_user_analyses(
            current_user["user_id"], limit=60, include_imports=True
        )
        recommendations, based_on_analysis = recommendation_engine.generate_recommendations(
            analyses=recent_analyses, max_suggestions=8
        )
        suggestions = [
            Suggestion(
                title=rec["title"],
                description=rec["description"],
                category=rec["category"],
                priority=rec["priority"],
                blog_id=rec.get("blog_id"),
                external_url=rec.get("external_url"),
            )
            for rec in recommendations
        ]
        return SuggestionsResponse(suggestions=suggestions, basedOnAnalysis=based_on_analysis)
    except Exception as e:
        logger.error(f"Suggestions error: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail="Failed to get suggestions")


def _top_emotion(emotions) -> str:
    if not isinstance(emotions, dict) or not emotions:
        return ""
    emotion, _ = max(emotions.items(), key=lambda kv: kv[1] if isinstance(kv[1], (int, float)) else 0)
    return emotion


@router.get("/export", dependencies=_per_user(dashboard_limiter))
async def export_data(
    time_range: str = Query("30d", pattern=TIME_RANGE),
    format: str = Query("json", pattern="^(json|csv)$"),
    tz_offset: int = Query(0, ge=-900, le=900),
    current_user: dict = Depends(get_current_user)
):
    """Export your analyses (including your messages from imported chats) for the chosen period"""
    try:
        analyses = await analysis_service.get_user_analyses(
            current_user["user_id"], limit=5000, time_range=time_range, include_imports=True
        )
        stats = await analysis_service.get_dashboard_data(current_user["user_id"], time_range, tz_offset)
        if format == "json":
            return json_safe({
                "export_date": utcnow(),
                "time_range": time_range,
                "summary": stats,
                "analyses": analyses,
                "total_records": len(analyses),
            })
        rows = [
            {
                "timestamp": a.get("timestamp"),
                "message": a.get("message", ""),
                "sentiment": a.get("sentiment", ""),
                "confidence": a.get("confidence", ""),
                "compound": a.get("compound", ""),
                "top_emotion": _top_emotion(a.get("emotions")),
                "source": "chat_import" if a.get("source") == "bulk_import" else (a.get("source") or "direct"),
            }
            for a in analyses
        ]
        return json_safe({"format": "csv", "data": rows, "summary": stats})
    except Exception as e:
        logger.error(f"Export data error: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail="Failed to export data")


async def _report_inputs(current_user: dict, time_range: str, default_name: str, tz_offset: int = 0):
    analyses = await analysis_service.get_user_analyses(
        current_user["user_id"], limit=REPORT_LIMIT, time_range=time_range, include_imports=True
    )
    if not analyses:
        raise HTTPException(
            status_code=404,
            detail="No analysis data found for this period. Analyze some messages or choose a longer period."
        )
    user = await user_service.get_user_by_id(current_user["user_id"]) or {}
    user_info = {
        "user_id": current_user["user_id"],
        "name": user.get("full_name") or default_name,
        "email": user.get("email") or current_user.get("email", ""),
        "time_range": time_range,
        "tz_offset": tz_offset,
    }
    return analyses, user_info


def _pdf_response(buffer, prefix: str) -> StreamingResponse:
    filename = f"{prefix}_{utcnow().strftime('%Y%m%d_%H%M%S')}.pdf"
    return StreamingResponse(
        buffer,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.get("/reports/personal", dependencies=_per_user(report_limiter))
async def generate_personal_report(
    time_range: str = Query("30d", pattern=TIME_RANGE),
    tz_offset: int = Query(0, ge=-900, le=900),
    current_user: dict = Depends(get_current_user)
):
    """Generate Personal Mental Health Report PDF"""
    try:
        analyses, user_info = await _report_inputs(current_user, time_range, "User", tz_offset)
        recommendations, _ = recommendation_engine.generate_recommendations(analyses=analyses, max_suggestions=8)
        pdf_buffer = await report_generator.generate_personal_report(
            user_info=user_info, analyses=analyses, recommendations=recommendations
        )
        return _pdf_response(pdf_buffer, "Mental_Health_Personal_Report")
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Personal report generation error: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail="Failed to generate the personal report. Please try again.")


@router.get("/reports/clinical", dependencies=_per_user(report_limiter))
async def generate_clinical_summary(
    time_range: str = Query("30d", pattern=TIME_RANGE),
    tz_offset: int = Query(0, ge=-900, le=900),
    current_user: dict = Depends(get_current_user)
):
    """Generate Clinical Summary Report PDF for healthcare providers"""
    try:
        analyses, user_info = await _report_inputs(current_user, time_range, "Patient", tz_offset)
        recommendations, _ = recommendation_engine.generate_recommendations(analyses=analyses, max_suggestions=8)
        pdf_buffer = await report_generator.generate_clinical_summary(
            user_info=user_info, analyses=analyses, recommendations=recommendations
        )
        return _pdf_response(pdf_buffer, "Mental_Health_Clinical_Summary")
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Clinical summary generation error: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail="Failed to generate the clinical summary. Please try again.")


@router.get("/reports/charts", dependencies=_per_user(report_limiter))
async def generate_data_charts(
    time_range: str = Query("30d", pattern=TIME_RANGE),
    tz_offset: int = Query(0, ge=-900, le=900),
    current_user: dict = Depends(get_current_user)
):
    """Generate comprehensive Data Charts PDF with all visualizations"""
    try:
        analyses, user_info = await _report_inputs(current_user, time_range, "User", tz_offset)
        pdf_buffer = await report_generator.generate_data_charts_report(user_info=user_info, analyses=analyses)
        return _pdf_response(pdf_buffer, "Mental_Health_Data_Charts")
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Data charts generation error: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail="Failed to generate the data charts. Please try again.")
