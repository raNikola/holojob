"""LinkedIn publishes one posting as several ads, one per city. Only an identical text makes them one (owner decision 2026-12-05)."""

from dedupe_jobs import dedupe_jobs, posting_key

TEXT = "Own the roadmap of our payments product and work with engineering every day. " * 4


def _ad(city, job_id, company="Acme", title="Senior Product Manager", source="linkedin", **extra):
    return {
        "title": title,
        "company": company,
        "location": f"{city}, Serbia",
        "source": source,
        "jobUrl": f"https://www.linkedin.com/jobs/view/{job_id}",
        "description": TEXT,
        **extra,
    }


def test_role_cross_posted_to_three_cities_collapses_to_one():
    ads = [_ad("Belgrade", 1), _ad("Novi Sad", 2), _ad("Nis", 3)]
    assert len(dedupe_jobs(ads)) == 1


def test_one_posting_keeps_every_place_id_and_date():
    ads = [_ad("Belgrade", 1, jobId="a", datePosted="2026-12-01"), _ad("Nis", 2, jobId="b", datePosted="2026-12-02", description=f"<p>{TEXT.upper()}</p>")]
    kept = dedupe_jobs(ads)
    assert len(kept) == 1
    other = kept[0]["alsoPosted"][0]
    assert {kept[0]["jobId"], other["jobId"]} == {"a", "b"} and {kept[0]["location"], other["location"]} == {"Belgrade, Serbia", "Nis, Serbia"}
    assert other["datePosted"] and other["jobUrl"]


def test_american_express_gbt_two_different_texts_are_never_merged():
    ads = [_ad("Manchester", 1, company="American Express Global Business Travel", title="Product Manager", description=f"{TEXT} Based in our Manchester team."),
           _ad("Chicago", 2, company="American Express Global Business Travel", title="Product Manager", description=f"{TEXT} Based in our Chicago team.")]
    assert len(dedupe_jobs(ads)) == 2


def test_revolut_two_text_variants_stay_apart_and_each_pair_of_identical_texts_is_one():
    def ad(job_id, customers):
        return _ad("Remote", job_id, company="Revolut", title="Lead Product Owner (Fraud)", description=f"{TEXT} We help {customers} million customers.")

    kept = dedupe_jobs([ad(1, 80), ad(2, 80), ad(3, 85), ad(4, 85)])
    assert len(kept) == 2 and len({posting_key(j) for j in kept}) == 2


def test_an_empty_or_thin_text_confirms_nothing():
    assert len(dedupe_jobs([_ad("Belgrade", 1, description=""), _ad("Nis", 2, description="")])) == 2
    assert len(dedupe_jobs([_ad("Belgrade", 1, description="Short."), _ad("Nis", 2, description="Short.")])) == 2


def test_same_url_collapses():
    assert len(dedupe_jobs([_ad("Belgrade", 1), _ad("Belgrade", 1)])) == 1


def test_different_company_is_kept():
    ads = [_ad("Belgrade", 1), _ad("Belgrade", 2, company="Globex")]
    assert len(dedupe_jobs(ads)) == 2


def test_one_posting_from_two_sources_is_one():
    ads = [_ad("Serbia", 1, company="Fundraise Up Serbia", source="linkedin"), _ad("Serbia", 2, company="Fundraise Up", source="fundraiseup", provider="greenhouse")]
    assert len(dedupe_jobs(ads)) == 1


def test_ad_without_company_is_never_merged_by_title():
    ads = [_ad("Belgrade", 1, company=""), _ad("Nis", 2, company="")]
    assert len(dedupe_jobs(ads)) == 2
