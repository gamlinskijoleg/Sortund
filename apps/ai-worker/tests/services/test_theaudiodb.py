import pytest

from app.services.theaudiodb import fetch_release_year_from_theaudiodb


class MockResponse:
    def __init__(self, status, json_data):
        self.status = status
        self.json_data = json_data

    async def json(self):
        return self.json_data

    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc_val, exc_tb):
        pass


@pytest.fixture
def mock_session():
    class MockSession:
        def __init__(self):
            self.responses = []
            self.urls_called = []
            self.params_sent = []

        def set_responses(self, responses):
            self.responses = responses

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc_val, exc_tb):
            pass

        def get(self, url, params=None):
            self.urls_called.append(url)
            self.params_sent.append(params)
            return self.responses.pop(0)

    return MockSession()


@pytest.mark.asyncio
async def test_fetch_release_year_from_theaudiodb_success(mocker, mock_session):
    mocker.patch("app.services.theaudiodb.aiohttp.ClientSession", return_value=mock_session)

    # Need two responses: one for track search, one for album search
    mock_session.set_responses(
        [
            MockResponse(
                200,
                {"track": [{"idAlbum": "999"}]},
            ),
            MockResponse(
                200,
                {"album": [{"intYearReleased": "1988"}]},
            ),
        ]
    )

    year = await fetch_release_year_from_theaudiodb("Artist", "Title")
    assert year == 1988
    assert len(mock_session.urls_called) == 2


@pytest.mark.asyncio
async def test_fetch_release_year_from_theaudiodb_unknown_artist():
    year = await fetch_release_year_from_theaudiodb("Unknown Artist", "Title")
    assert year is None


@pytest.mark.asyncio
async def test_fetch_release_year_from_theaudiodb_no_track(mocker, mock_session):
    mocker.patch("app.services.theaudiodb.aiohttp.ClientSession", return_value=mock_session)
    mock_session.set_responses(
        [
            MockResponse(
                200,
                {"track": None},
            )
        ]
    )

    year = await fetch_release_year_from_theaudiodb("Artist", "Title")
    assert year is None


@pytest.mark.asyncio
async def test_names_are_sent_as_query_params_not_spliced_into_url(mocker, mock_session):
    mocker.patch("app.services.theaudiodb.aiohttp.ClientSession", return_value=mock_session)
    mock_session.set_responses(
        [
            MockResponse(200, {"track": [{"idAlbum": 7}]}),
            MockResponse(200, {"album": [{"intYearReleased": "1970"}]}),
        ]
    )

    year = await fetch_release_year_from_theaudiodb("Simon & Garfunkel", "Bridge Over Troubled Water (Live)")

    assert year == 1970
    assert all("?" not in url for url in mock_session.urls_called)
    assert mock_session.params_sent == [
        {"s": "Simon & Garfunkel", "t": "Bridge Over Troubled Water"},
        {"m": "7"},
    ]
