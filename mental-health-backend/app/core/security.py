from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from fastapi import HTTPException, Depends, status
import jwt
from jwt import PyJWTError
from datetime import datetime, timedelta
from typing import Dict, Iterable, Optional, Tuple
import hashlib
import hmac
import secrets
import time
from bson import ObjectId
from .config import settings
from .database import get_database

security = HTTPBearer(auto_error=False)

# ── Device tokens ─────────────────────────────────────────────────────────────
# A browser or phone that signs in to an account gets a long-lived device token for it (kept when
# the user signs out). Wrong passwords sent with that token count only against that device, so
# nobody can lock the owner out of their own devices by failing to sign in on purpose; devices the
# account has never used share the stricter per-account limit. (OWASP: "Slow Down Online Guessing
# Attacks with Device Cookies".) Device tokens are signed with their own key: they never work as
# sessions, and sessions never work as device tokens.
DEVICE_TOKEN_DAYS = 365
MAX_DEVICE_TOKENS = 5          # a shared device keeps tokens for a few accounts
_DEVICE_KEY = hmac.new(settings.JWT_SECRET.encode(), b"health-peek device tokens v1", hashlib.sha256).hexdigest()


def _account_tag(user_id: str) -> str:
    """Which account a device token is for, without putting the account id in it."""
    return hmac.new(_DEVICE_KEY.encode(), str(user_id).encode(), hashlib.sha256).hexdigest()[:32]


def create_device_token(user_id: str) -> str:
    claims = {
        "typ": "device",
        "acct": _account_tag(user_id),
        "did": secrets.token_urlsafe(12),
        "exp": int(time.time()) + DEVICE_TOKEN_DAYS * 86400,
    }
    return jwt.encode(claims, _DEVICE_KEY, algorithm="HS256")


def trusted_device(tokens: Iterable[str], user_id: str) -> Optional[Tuple[str, str]]:
    """(device id, token) for the first of `tokens` issued to this account, else None."""
    tag = _account_tag(user_id)
    for token in list(tokens or [])[:MAX_DEVICE_TOKENS]:
        try:
            claims = jwt.decode(token, _DEVICE_KEY, algorithms=["HS256"])
        except PyJWTError:
            continue
        if claims.get("typ") == "device" and claims.get("did") and hmac.compare_digest(str(claims.get("acct", "")), tag):
            return str(claims["did"]), token
    return None

def create_access_token(data: dict, expires_delta: Optional[timedelta] = None):
    """Create JWT access token"""
    to_encode = data.copy()
    if expires_delta:
        expire = datetime.utcnow() + expires_delta
    else:
        expire = datetime.utcnow() + timedelta(hours=settings.JWT_EXPIRATION_HOURS)
    
    to_encode.update({"exp": expire})
    encoded_jwt = jwt.encode(to_encode, settings.JWT_SECRET, algorithm=settings.JWT_ALGORITHM)
    return encoded_jwt

def verify_token(token: str) -> dict:
    """Verify JWT token"""
    try:
        payload = jwt.decode(token, settings.JWT_SECRET, algorithms=[settings.JWT_ALGORITHM])
        return payload
    except PyJWTError:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Your session has expired. Please sign in again."
        )

# Accounts recently confirmed to still exist (user id -> when), so a deleted or deactivated account's
# sessions stop working within a minute without a database read on every request
_ACCOUNT_CHECK_SECONDS = 60
_active_accounts: Dict[str, float] = {}


async def _account_is_active(user_id: str) -> bool:
    now = time.monotonic()
    checked = _active_accounts.get(user_id)
    if checked is not None and now - checked < _ACCOUNT_CHECK_SECONDS:
        return True
    if not ObjectId.is_valid(user_id):
        return False
    user = await get_database().users.find_one({"_id": ObjectId(user_id)}, {"is_active": 1})
    if not user or user.get("is_active") is False:
        _active_accounts.pop(user_id, None)
        return False
    if len(_active_accounts) > 10000:
        _active_accounts.clear()
    _active_accounts[user_id] = now
    return True


def forget_account(user_id: str) -> None:
    """Call when an account is deleted: its tokens stop working immediately."""
    _active_accounts.pop(user_id, None)


async def get_current_user(credentials: HTTPAuthorizationCredentials = Depends(security)):
    """Get current authenticated user"""
    if not credentials:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Not authenticated"
        )
    
    payload = verify_token(credentials.credentials)
    user_id = payload.get("sub")
    if user_id is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Could not validate credentials"
        )
    if not await _account_is_active(str(user_id)):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Your session has expired. Please sign in again."
        )

    return {"user_id": user_id, "email": payload.get("email")}

async def get_optional_user_id(credentials: HTTPAuthorizationCredentials = Depends(security)) -> Optional[str]:
    """The signed-in user's id when a valid token is sent; None for anonymous or expired requests.
    For public endpoints that only personalise their response (they never fail with 401)."""
    if not credentials:
        return None
    try:
        payload = jwt.decode(credentials.credentials, settings.JWT_SECRET, algorithms=[settings.JWT_ALGORITHM])
    except PyJWTError:
        return None
    return payload.get("sub")

def hash_password(password: str) -> str:
    """Hash password with salt"""
    salt = secrets.token_hex(16)
    pwd_hash = hashlib.pbkdf2_hmac('sha256', password.encode('utf-8'), salt.encode('utf-8'), 100000)
    return f"{salt}${pwd_hash.hex()}"

def verify_password(password: str, hashed: str) -> bool:
    """Verify password against hash"""
    try:
        salt, pwd_hash = hashed.split('$')
        candidate = hashlib.pbkdf2_hmac('sha256', password.encode('utf-8'), salt.encode('utf-8'), 100000).hex()
        return hmac.compare_digest(candidate, pwd_hash)  # constant time
    except (ValueError, AttributeError):
        return False