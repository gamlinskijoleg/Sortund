from typing import List, Optional

from pydantic import BaseModel, Field


class NameLookupItem(BaseModel):
    query: str = Field(min_length=1, max_length=300)
    is_cover: bool = False
    # The app's own split of "Left - Right"; the catalogue may confirm it or swap the sides.
    artist: Optional[str] = Field(default=None, max_length=300)
    title: Optional[str] = Field(default=None, max_length=300)


class NameLookupRequest(BaseModel):
    items: List[NameLookupItem] = Field(max_length=50)


class NameLookupResult(BaseModel):
    artist: Optional[str] = None
    title: Optional[str] = None
    source: Optional[str] = None


class NameLookupResponse(BaseModel):
    results: List[NameLookupResult]
