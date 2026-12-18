import httpx

from app.nodes import node_registry
from app.nodes.geocoder import AddressBook, area_address, short_address

PAYLOAD = {"address": {"road": "Sector 26 Road", "suburb": "Nigdi", "city": "Pune", "postcode": "411044"}}
EXPECTED = "Sector 26 Road, Nigdi, Pune, 411044"


def test_short_address_falls_back_to_display_name():
    assert short_address(PAYLOAD) == EXPECTED
    assert short_address({"display_name": "Somewhere"}) == "Somewhere"
    assert short_address({"error": "Unable to geocode"}) is None


def test_each_position_is_asked_once_and_cached(db):
    asked = []

    def reply(request):
        asked.append(request.url.params["lat"])
        return httpx.Response(200, json=PAYLOAD)

    nodes = node_registry.nodes()

    async def scenario():
        transport = httpx.MockTransport(reply)
        book = AddressBook("http://geocoder.test/reverse", interval_sec=0, transport=transport)
        assert (await book.lookup(nodes))["pending"] == len(nodes)
        await book._task
        assert await book.lookup(nodes) == {"addresses": {str(n.uid): EXPECTED for n in nodes}, "pending": 0}
        assert len(asked) == len(nodes)

        # A restart reads the cache instead of asking again
        restarted = AddressBook("http://geocoder.test/reverse", transport=transport)
        assert (await restarted.lookup(nodes))["pending"] == 0
        assert len(asked) == len(nodes)

    db(scenario)


def test_a_failing_geocoder_is_not_retried_at_once(db):
    async def scenario():
        nodes = node_registry.nodes()
        book = AddressBook("http://geocoder.test/reverse", interval_sec=0,
                           transport=httpx.MockTransport(lambda request: httpx.Response(503)))
        await book.lookup(nodes)
        await book._task
        assert await book.lookup(nodes) == {"addresses": {}, "pending": 0}

    db(scenario)


def test_an_empty_url_turns_lookups_off(db):
    async def scenario():
        assert (await AddressBook("").lookup(node_registry.nodes()))["pending"] == 0

    db(scenario)


def test_area_address_skips_repeats_and_gaps():
    assert area_address({"locality": "Nigdi", "city": "Pimpri-Chinchwad", "postcode": "411044"}) == "Nigdi, Pimpri-Chinchwad"
    assert area_address({"locality": "Pune", "city": "Pune"}) == "Pune"
    assert area_address({}) is None


def test_a_key_selects_bigdatacloud_and_is_never_logged(db, caplog):
    asked = []

    def reply(request):
        asked.append(request.url)
        return httpx.Response(403)

    async def scenario():
        book = AddressBook("", api_key="secret-key", interval_sec=0, transport=httpx.MockTransport(reply))
        await book.lookup(node_registry.nodes())
        await book._task

    db(scenario)
    assert asked[0].host == "api-bdc.net"
    assert asked[0].params["key"] == "secret-key"
    assert "403" in caplog.text
    assert "secret-key" not in caplog.text
