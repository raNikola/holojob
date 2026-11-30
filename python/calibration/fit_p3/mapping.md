# Approach 3 mapping (code, python/calibration/fit_p3.py `categorize`); thresholds in thresholds.json are starting hypotheses

Ratings come from the P3 reply after anchoring: a rating whose ad quote is not found verbatim in the ad text is `unclear`.

R responsibilities = the Fit 3 class of the anchored function role (fit3.anchor, title demotion rule included): target -> core, adjacent -> partial, other -> different, no anchored role -> unclear.
C competencies = the anchored core competencies (fit3.anchor: a core mark without a verbatim ad quote falls to secondary). Each carries the model's status shown / transferable / missing / unclear and the id of the profile line it rests on.
  - A status shown or transferable whose evidence id is not a profile line id becomes unclear.
  - Code sets contradicted when the cited profile line is an experience boundary with stance "none" (whatever status the model gave). The model never says contradicted.
  - resolved = shown + transferable + contradicted. missing and unclear stay out of the denominator (M-out).
  - coverage = (shown + 0.5 x transferable) / resolved.
  - reliable = at least one core competency and resolved >= reliableResolvedShare x core competencies.
T transfer = direct / transferable / none / unclear (needs an anchored ad quote).
I interests = aligned / neutral / conflicting / unclear (needs an anchored ad quote).
S seniority = candidate level minus the ad's level on junior 1, mid 2, senior 3, lead 4, head 5. The ad level needs an anchored ad quote.
  - below1 = the candidate is one level BELOW the ad's level; below2 = two or more below.
  - above1 = the candidate is one level ABOVE the ad's level; above2 = two or more above.
  - match = same level; unclear when either level is unknown.
D domain = the ad's industry named by the model from DOMAINS with an anchored quote, compared by code with the candidate's confirmed industries (fit3_industry.compare): match / different / unknown.

First rule that matches wins:

1. Irrelevant: R = different AND the second opinion (the stored Fit 3 class of the same ad) is "other".
   R = different without that agreement -> Possible, reason insufficient_information, secondOpinion = disagrees / pending.
2. Weak, verified: the rule that fired and the anchored quote behind it are recorded.
   W1 R = partial, reliable, coverage < weakCoveragePartial (quote: the function quote)
   W2 R = core, reliable, coverage < weakCoverageCore (quote: the function quote; the counted units are listed)
   W3 T = none AND D = different (quotes: transfer and domain)
   (W4 removed, owner 2026-11-30: a level two or more above the ad is Possible, not Weak)
   W5 I = conflicting (quote: the interests quote)
3. Excellent: R = core, reliable, coverage >= excellentCoverage, T in {direct, transferable}, S in {match, above1}, I != conflicting, D != different.
4. Strong: R = core, reliable, coverage >= strongCoverage, T != none, S in {below1, match, above1, unclear}, I != conflicting.
5. Possible, with a reason code:
   insufficient_information: R = unclear, or no core competency, or not reliable with unclear outnumbering missing among the unresolved core units, or the second opinion does not confirm "different".
   weak_overlap: not reliable with missing outnumbering unclear (the profile shows nothing for most core units), and everything else (real gaps: partial work with enough coverage, core coverage between the Weak and Strong lines, T = none, S = below2 or above2, ...).

Unknown never lowers below Possible: an unclear rating never fires a Weak rule, and Strong accepts an unclear seniority, transfer or interests.
Collapse for the comparison with today's tiers: Excellent + Strong -> Strong, Possible -> Possible, Weak + Irrelevant -> Weak.
P2 maps its 0-100 number by p2Thresholds (85 / 70 / 55 / 40 -> Excellent / Strong / Possible / Weak / Irrelevant). P1 names the category itself. In P1 and P2 an Irrelevant needs the same second opinion, and an Irrelevant or Weak without a verified quote becomes Possible (own proposal, so all three approaches share the guard).
