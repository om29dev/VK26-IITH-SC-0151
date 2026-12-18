import pytest

from app.nodes import LayoutError
from app.nodes.registry import GATEWAY, MAX_NODES, MAX_RADIUS_M, RELAY, Node
from tests.support.layouts import site


@pytest.fixture
def registry():
    return site()


def roles(registry):
    return {n.number: n.role for n in registry.nodes()}


def test_devices_are_added_later_without_touching_the_existing_ones(registry):
    before = [(n.uid, n.number, n.network, n.role) for n in registry.nodes()]
    added = registry.add_devices(2, 1)
    assert [(n.number, n.role) for n in added] == [(4, RELAY), (5, RELAY)]
    fresh = registry.add_devices(3)
    assert [n.network for n in fresh] == [2] * 3
    assert [n.role for n in fresh] == [GATEWAY, RELAY, RELAY]
    assert [(n.uid, n.number, n.network, n.role) for n in registry.nodes()][:3] == before
    assert [n.name for n in registry.networks()] == ["Network 1", "Network 2"]


@pytest.mark.parametrize("count, network", [(0, None), (MAX_NODES, None), (1, 0)])
def test_impossible_additions_are_refused(registry, count, network):
    with pytest.raises(LayoutError):
        registry.add_devices(count, network)


def test_a_stored_radius_beyond_radio_range_is_cut_to_it(registry):
    registry.load([Node(uid=1, number=1, name="Node 1", radius=260.0)], [])
    assert registry.get(1).radius == MAX_RADIUS_M


def test_renumbering_keeps_the_permanent_key(registry):
    node = registry.by_number(2)
    registry.update(node.uid, number=40)
    assert registry.get(node.uid).number == 40 and registry.number_of(node.uid) == 40
    assert registry.number_of(999) == 999
    assert registry.by_number(2) is None


@pytest.mark.parametrize("change", [
    {"number": 1}, {"number": 0}, {"network": 0}, {"role": "boss"}, {"sensors": ["gas"]},
    {"radius": 0}, {"radius": 171}, {"lat": 10.0, "lng": None}, {"lat": 95.0, "lng": 10.0},
])
def test_invalid_edits_are_refused(registry, change):
    with pytest.raises(LayoutError):
        registry.update(registry.by_number(2).uid, **change)


def test_each_network_keeps_exactly_one_gateway(registry):
    second = registry.by_number(2)
    registry.update(second.uid, role=GATEWAY)
    assert roles(registry) == {1: RELAY, 2: GATEWAY, 3: RELAY}
    with pytest.raises(LayoutError, match="Every network needs one"):
        registry.update(second.uid, role=RELAY)
    registry.delete(second.uid)
    assert sum(r == GATEWAY for r in roles(registry).values()) == 1
    added = registry.create(network=2)
    assert added.role == GATEWAY and added.sensors == []
    assert registry.create(network=2, role=GATEWAY).role == GATEWAY
    assert registry.get(added.uid).role == RELAY


def test_deleting_and_missing_nodes(registry):
    uid = registry.by_number(3).uid
    registry.delete(uid)
    assert registry.get(uid).deleted and len(registry.nodes()) == 2
    for action in (lambda: registry.delete(uid), lambda: registry.update(uid, name="x")):
        with pytest.raises(LayoutError):
            action()
    assert registry.resolve({"node_uid": uid}) is None


def test_an_original_board_binds_to_its_compiled_pole_id(registry):
    node = registry.resolve({"pole_id": 2, "mesh_node_id": 778899})
    assert node.number == 3 and node.hardware_id == "778899" and registry.dirty
    assert registry.resolve({"mesh_node_id": 778899}).uid == node.uid
    assert registry.resolve({"pole_id": 1}).number == 2
    assert registry.resolve({}) is None
    assert registry.resolve({"node_uid": node.uid}).uid == node.uid


def test_an_unknown_board_is_registered_and_never_dropped(registry):
    node = registry.resolve({"mesh_node_id": 42, "network": 2})
    assert node.name == f"Unplaced device {node.number}" and node.network == 2
    assert node.public()["placed"] is False
    assert registry.resolve({"pole_id": 9}).hardware_id == "pole:9"
    assert registry.resolve({"pole_id": 3, "mesh_node_id": 5}).legacy_pole_id == 3


def test_a_number_without_a_board_id_matches_the_shown_number(registry):
    registry.add_devices(3, 1)
    assert registry.resolve({"pole_id": 5}).number == 5


def test_assigning_a_detected_board_moves_it_to_the_placed_node(registry):
    target = registry.by_number(2)
    stand_in = registry.resolve({"mesh_node_id": 42})
    registry.assign_device(stand_in.uid, target.uid)
    assert registry.get(target.uid).hardware_id == "42"
    assert registry.get(stand_in.uid).deleted
    assert registry.resolve({"mesh_node_id": 42}).uid == target.uid


def test_assign_device_refuses_bad_pairs(registry):
    a, b = registry.by_number(1).uid, registry.by_number(2).uid
    for detected, target in ((99, a), (a, 99), (a, a), (a, b)):
        with pytest.raises(LayoutError):
            registry.assign_device(detected, target)


def test_one_board_cannot_belong_to_two_nodes(registry):
    registry.update(registry.by_number(1).uid, hardware_id="7")
    with pytest.raises(LayoutError, match="already assigned"):
        registry.update(registry.by_number(2).uid, hardware_id="7")


def test_networks_can_be_named_and_given_ports(registry):
    registry.add_devices(1, 2)
    assert registry.update_network(2, name="  East ", serial_port="COM7").name == "East"
    with pytest.raises(LayoutError, match="already used"):
        registry.update_network(1, serial_port="COM7")
    assert registry.update_network(2, name=" ", serial_port="").serial_port is None
    with pytest.raises(LayoutError):
        registry.update_network(9)


def test_the_site_cannot_exceed_its_limit(registry):
    registry.load([Node(uid=i, number=i, name=str(i)) for i in range(1, MAX_NODES + 1)], [])
    with pytest.raises(LayoutError):
        registry.create()
    assert registry.resolve({"mesh_node_id": 123456}) is None


def test_a_layout_can_be_exported_and_imported(registry):
    uid_of_two = registry.by_number(2).uid
    exported = registry.as_dict()
    exported["nodes"].append({"number": 9, "network": 2, "sensors": ["voltage"]})
    exported["networks"].append({"number": 2, "name": "East"})
    registry.delete(registry.by_number(3).uid)
    registry.import_layout(exported)
    assert registry.by_number(2).uid == uid_of_two, "history follows the number"
    assert registry.by_number(9).role == GATEWAY
    assert [n.name for n in registry.networks()] == ["Network 1", "East"]


@pytest.mark.parametrize("nodes", [
    [], [{"number": 1}, {"number": 1}], [{"number": i} for i in range(1, MAX_NODES + 2)],
    [{"number": 1, "sensors": ["gas"]}],
])
def test_bad_layout_files_change_nothing(registry, nodes):
    before = registry.as_dict()
    with pytest.raises(LayoutError):
        registry.import_layout({"nodes": nodes})
    assert registry.as_dict() == before
