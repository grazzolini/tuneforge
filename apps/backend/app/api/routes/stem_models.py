from __future__ import annotations

from fastapi import APIRouter

from app.schemas import StemModelSchema, StemModelsResponse
from app.services.section_detection import sections_unavailable_reason
from app.services.stem_models import list_stem_model_infos

router = APIRouter(prefix="/stem-models", tags=["stem-models"])


@router.get("", response_model=StemModelsResponse)
def stem_models() -> StemModelsResponse:
    return StemModelsResponse(
        sections_unavailable_reason=sections_unavailable_reason(),
        models=[StemModelSchema.model_validate(model) for model in list_stem_model_infos()]
    )
