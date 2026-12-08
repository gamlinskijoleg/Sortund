from pydantic import BaseModel, Field


class NameLookupItem(BaseModel):
    query: str = Field(min_length=1, max_length=300)
    is_cover: bool = False
    # The app's own split of "Left - Right"; the catalogue may confirm it or swap the sides.
    artist: str | None = Field(default=None, max_length=300)
    title: str | None = Field(default=None, max_length=300)


class NameLookupRequest(BaseModel):
    items: list[NameLookupItem] = Field(max_length=50)


class NameLookupResult(BaseModel):
    artist: str | None = None
    title: str | None = None
    source: str | None = None


class NameLookupResponse(BaseModel):
    results: list[NameLookupResult]
