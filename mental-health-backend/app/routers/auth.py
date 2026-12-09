from fastapi import APIRouter, HTTPException, Depends, Request, status
from ..models.schemas import AccountDeleteRequest, UserCreate, UserLogin, UserResponse, UserUpdate
from ..services.user_service import normalize_email, user_service
from ..core.config import settings
from ..core.rate_limit import (
    GLOBAL, client_ip, device_failure_limiter, login_failure_limiter, login_ip_failure_limiter, login_ip_limiter,
    login_limiter, password_check_limiter, profile_limiter, register_global_limiter, register_limiter,
)
from ..core.security import create_access_token, create_device_token, forget_account, get_current_user, trusted_device
from ..core.storage import storage_guard
from ..utils.serialization import as_utc
import logging

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/auth", tags=["Authentication"])


def _token_response(user: dict, device_token: str) -> dict:
    access_token = create_access_token(data={"sub": user["id"], "email": user["email"]})
    return {
        "access_token": access_token,
        "token_type": "bearer",
        "expires_in": settings.JWT_EXPIRATION_HOURS * 3600,
        # Kept by the app after signing out and sent with later sign-ins (see core/security.py)
        "device_token": device_token,
        "user": {
            "id": user["id"],
            "email": user["email"],
            "full_name": user.get("full_name"),
            "profile_image": user.get("profile_image"),
            "is_admin": user.get("is_admin", False),
        },
    }


def _user_response(user: dict) -> UserResponse:
    return UserResponse(
        id=user["id"],
        email=user["email"],
        full_name=user.get("full_name"),
        profile_image=user.get("profile_image"),
        created_at=as_utc(user["created_at"]),
        is_active=user.get("is_active", True),
        is_admin=user.get("is_admin", False),
    )


@router.post("/register", max_body_size=settings.MAX_PROFILE_REQUEST_BYTES)
async def register(user_data: UserCreate, request: Request):
    """Register a new user"""
    register_limiter.check(client_ip(request))
    register_global_limiter.check(GLOBAL)
    if user_data.profile_image:
        _check_profile_image(user_data.profile_image)
    await storage_guard.ensure_room(large=False)
    try:
        user = await user_service.create_user(user_data)
        return _token_response(user, create_device_token(user["id"]))
    except ValueError as e:
        if "already exists" in str(e).lower():
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="An account with this email already exists. Please try logging in instead."
            )
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Registration error: {e}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="We're experiencing technical difficulties. Please try again in a moment."
        )


@router.post("/login")
async def login(credentials: UserLogin, request: Request):
    """Authenticate user and return access token"""
    ip = client_ip(request)
    email = normalize_email(credentials.email)
    login_limiter.check(f"{ip}:{email}")
    login_ip_limiter.check(ip)
    try:
        account = await user_service.find_by_email(email)
    except Exception as e:
        logger.error(f"Login error: {e}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="We're experiencing technical difficulties. Please try again in a moment."
        )
    # Wrong passwords from a device that has signed in to this account before count only against that
    # device. From anywhere else they count against the account (however many addresses the guesses
    # come from) and the address (one password tried on many accounts). So a password guesser can't
    # lock the owner out of the phone or browser they normally use.
    device = trusted_device(credentials.device_tokens, str(account["_id"])) if account else None
    guards = ([(device_failure_limiter, device[0])] if device
              else [(login_failure_limiter, email), (login_ip_failure_limiter, ip)])
    for limiter, key in guards:
        limiter.ensure_allowed(key)
    try:
        user = await user_service.check_credentials(account, credentials.password)
    except Exception as e:
        logger.error(f"Login error: {e}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="We're experiencing technical difficulties. Please try again in a moment."
        )
    if not user:
        for limiter, key in guards:
            limiter.record(key)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid email or password. Please check your credentials and try again."
        )
    return _token_response(user, device[1] if device else create_device_token(user["id"]))


@router.get("/me", response_model=UserResponse)
async def get_current_user_info(current_user: dict = Depends(get_current_user)):
    """Get current user information"""
    user = await user_service.get_user_by_id(current_user["user_id"])
    if not user:
        # The account no longer exists: treat like an invalid session
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Your session has expired. Please sign in again.")
    return _user_response(user)


@router.post("/logout")
async def logout():
    """Logout user (client-side token removal)"""
    return {"message": "Successfully logged out"}


@router.delete("/account")
async def delete_account(body: AccountDeleteRequest, current_user: dict = Depends(get_current_user)):
    """
    Permanently delete the signed-in account and all of its data. The password is asked again so a
    borrowed, unlocked device can't erase someone's account.
    """
    user_id = current_user["user_id"]
    user = await user_service.get_user_by_id(user_id)
    if not user:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Your session has expired. Please sign in again.")
    # Its own limit: wrong passwords here don't count towards (or lock) signing in
    password_check_limiter.ensure_allowed(user_id)
    if not await user_service.check_password(user_id, body.password):
        password_check_limiter.record(user_id)
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="That password isn't right.")
    try:
        await user_service.delete_account(user_id)
    except Exception as e:
        logger.error(f"Account deletion failed for {user_id}: {e}", exc_info=True)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="We couldn't delete your account right now. Please try again in a moment.",
        )
    forget_account(user_id)
    return {"success": True, "message": "Your account and all of its data have been deleted."}


@router.get("/validate-token")
async def validate_token(current_user: dict = Depends(get_current_user)):
    """Validate current token"""
    return {"valid": True, "user_id": current_user["user_id"]}


def _check_profile_image(image: str) -> None:
    if not image.startswith("data:image/"):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Profile image must be an image")
    if len(image) > settings.MAX_PROFILE_IMAGE_CHARS:
        raise HTTPException(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            detail="That image is too large. Please choose a smaller picture (under 300 KB)."
        )


@router.put("/profile", response_model=UserResponse, max_body_size=settings.MAX_PROFILE_REQUEST_BYTES)
async def update_profile(user_update: UserUpdate, current_user: dict = Depends(get_current_user)):
    """Update user profile information"""
    profile_limiter.check(current_user["user_id"])
    data = user_update.model_dump(exclude_unset=True)
    if data.get("profile_image"):
        _check_profile_image(data["profile_image"])
        await storage_guard.ensure_room(large=False)
    if not await user_service.update_user(current_user["user_id"], data):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Failed to update profile")
    user = await user_service.get_user_by_id(current_user["user_id"])
    if not user:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found")
    return _user_response(user)


@router.post("/profile-image", max_body_size=settings.MAX_PROFILE_REQUEST_BYTES)
async def update_profile_image(profile_data: dict, current_user: dict = Depends(get_current_user)):
    """Update user profile image"""
    profile_image = profile_data.get("profile_image")
    profile_limiter.check(current_user["user_id"])
    if not profile_image or not isinstance(profile_image, str):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Profile image is required")
    _check_profile_image(profile_image)
    await storage_guard.ensure_room(large=False)
    if not await user_service.update_user(current_user["user_id"], {"profile_image": profile_image}):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Failed to update profile image")
    return {"message": "Profile image updated successfully", "profile_image": profile_image}
