"""Reading's walk down the rank (owner spec 2026-12-08): what it may buy and when it stops. A mistake here costs money."""

import reading_walk


def walk(queue, *, paid, good, **kw):
    sent = []

    def run_batch(batch):
        sent.extend(batch)
        return True

    result = reading_walk.walk(queue, needs_call=lambda i: i in paid and i not in sent, run_batch=run_batch, counts=lambda i: i in good, batch_size=3, **kw)
    return sent, result


def test_it_buys_no_further_than_the_target_and_an_answered_ad_counts_for_free():
    queue = list(range(10))
    sent, result = walk(queue, paid=set(queue) - {0, 1}, good=set(queue), target=4)
    assert sent == [2, 3] and result["found"] == 4 and result["waiting"] == 0


def test_an_ad_that_does_not_make_the_list_takes_no_place_so_the_walk_goes_on():
    sent, result = walk(list(range(8)), paid=set(range(8)), good={0, 3, 5, 7}, target=3)
    assert result["found"] == 3 and sent == [0, 1, 2, 3, 4, 5]


def test_the_safety_cap_and_the_run_ads_limit_stop_it():
    sent, result = walk(list(range(9)), paid=set(range(9)), good=set(), target=5, cap=4)
    assert len(sent) == 4 and result["stopped"] == reading_walk.SAFETY_CAP and result["waiting"] == 5
    sent, result = walk(list(range(9)), paid=set(range(9)), good=set(), ads_left=2)
    assert sent == [0, 1] and result["stopped"] == reading_walk.ADS_LIMIT and result["waiting"] == 7
    sent, _ = walk(list(range(3)), paid=set(range(3)), good=set(), ads_left=0, is_counted_ad=lambda i: i == 0)
    assert sent == [0], "an ad the run already counted does not use the limit again"


def test_no_cap_left_sends_nothing():
    sent, result = walk([1, 2], paid={1, 2}, good=set(), cap=0)
    assert sent == [] and result["waiting"] == 2
