from __future__ import annotations

from offlinesync_server.app import RateLimiter


class Clock:
    def __init__(self) -> None:
        self.t = 1000.0

    def __call__(self) -> float:
        return self.t


def test_one_device_gets_its_burst_then_waits() -> None:
    clock = Clock()
    rl = RateLimiter(clock=clock)
    allowed = [rl.take_request("p", "alice", "d1", rate=2, burst=5) == 0 for _ in range(7)]
    assert allowed == [True] * 5 + [False] * 2
    clock.t += 0.5  # one token back
    assert rl.take_request("p", "alice", "d1", rate=2, burst=5) == 0


def test_rotating_device_ids_does_not_multiply_a_users_budget() -> None:
    clock = Clock()
    rl = RateLimiter(clock=clock)
    ok = sum(rl.take_request("p", "mallory", f"dev-{i}", rate=2, burst=5) == 0 for i in range(1000))
    assert ok == 5 * RateLimiter.PRINCIPAL_FACTOR  # the user's shared budget, not 5 per device id
    # Other users are unaffected.
    assert rl.take_request("p", "alice", "d1", rate=2, burst=5) == 0


def test_a_few_devices_of_one_user_each_get_their_own_burst() -> None:
    clock = Clock()
    rl = RateLimiter(clock=clock)
    for d in ("phone", "laptop", "tablet"):
        assert all(rl.take_request("p", "alice", d, rate=2, burst=5) == 0 for _ in range(5))


def test_memory_stays_bounded_while_every_request_is_allowed() -> None:
    clock = Clock()
    rl = RateLimiter(max_keys=1000, clock=clock)
    for i in range(20_000):
        clock.t += 0.01
        rl.take_request("p", f"user-{i}", "d", rate=20, burst=60)  # each user well within budget
        assert len(rl) <= 1000 + 2 * 300  # buckets idle for burst/rate = 3 s are swept
    assert len(rl) < 1700


def test_a_refused_request_consumes_nothing() -> None:
    clock = Clock()
    rl = RateLimiter(clock=clock)
    for _ in range(5):
        assert rl.take_request("p", "alice", "d1", rate=1, burst=5) == 0
    # d1 is empty: refusing it must not drain the shared user budget for the user's other devices.
    for _ in range(50):
        assert rl.take_request("p", "alice", "d1", rate=1, burst=5) > 0
    assert sum(rl.take_request("p", "alice", "d2", rate=1, burst=5) == 0 for _ in range(10)) == 5
