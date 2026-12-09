"""Small previews of uploaded pictures, so lists don't send every full-size image."""
import base64
import binascii
import io
import logging

from PIL import Image, ImageOps

logger = logging.getLogger(__name__)

THUMB_PX = 640                    # longest side of a list preview
KEEP_AS_IS_CHARS = 120_000        # data URIs this small are already fine as their own preview
MAX_SOURCE_PIXELS = 40_000_000    # refuse to decode bigger pictures (memory on the 512 MB tier)


def thumbnail_data_uri(data_uri: str) -> str:
    """
    A JPEG preview (longest side THUMB_PX) of an image data URI. Returns the image itself when it is
    already small, and "" when it can't be read (the apps then show their usual placeholder).
    """
    if not isinstance(data_uri, str) or not data_uri.startswith("data:image/"):
        return ""
    if len(data_uri) <= KEEP_AS_IS_CHARS:
        return data_uri
    try:
        raw = base64.b64decode(data_uri.partition(",")[2], validate=False)
        with Image.open(io.BytesIO(raw)) as source:
            if source.width * source.height > MAX_SOURCE_PIXELS:
                return ""
            source.draft("RGB", (THUMB_PX, THUMB_PX))   # JPEGs decode straight at a smaller size
            image = ImageOps.exif_transpose(source)
            image.thumbnail((THUMB_PX, THUMB_PX))
            if image.mode != "RGB":
                rgba = image.convert("RGBA")
                image = Image.new("RGB", rgba.size, (255, 255, 255))
                image.paste(rgba, mask=rgba.split()[-1])
            out = io.BytesIO()
            image.save(out, "JPEG", quality=78, optimize=True, progressive=True)
    except (OSError, ValueError, binascii.Error, Image.DecompressionBombError) as e:
        logger.warning(f"Could not make an image preview: {e}")
        return ""
    return "data:image/jpeg;base64," + base64.b64encode(out.getvalue()).decode()
