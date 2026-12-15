import { ALL_SEARCH_NOTE } from './jobListView.js'
/** Tooltip texts of the Jobs filters. Each says what the filter does in `filterJobs` (jobFilters.js), not what it might be expected to do. */
export const FILTER_HELP = {
  searchText: 'Type a word and press Enter to add it (up to 3, each its own tag). Keeps jobs whose title, company, location, source, provider, description or search term contains ANY of the words. Case does not matter. Other filters still apply on top (AND). ' + ALL_SEARCH_NOTE,
  location: 'Type a place and press Enter to add it (up to 3). Keeps jobs whose location text contains ANY of them. Case does not matter; a job with no location is hidden once you add one.',
  site: 'Where the ad was found: LinkedIn, Infostud, or a company career page such as nebius. Tick several to see them together; none ticked shows all.',
  status: 'Your own status for the job. “applied” lists jobs that have an application in the tracker, and shows nothing until the tracker has loaded.',
  remoteOnly: 'Shows only jobs the ad marks as remote.',
  provider: 'The connector that fetched the ad: LinkedIn, greenhouse, ashby, workable or infostud; “Manual” lists the jobs you added by hand. Tick several to see them together; none ticked shows all.',
  company: 'The hiring company, searchable, with the number of jobs each has in your list. A trailing country is ignored (“Fivetran Serbia” and “Fivetran” are one company) and case does not matter. Tick several to see them together; none ticked shows all.',
  salary: 'The pay the scorer read from the ad, in EUR per month. A job matches when its pay range overlaps yours; a single figure must lie inside it. Jobs with no readable pay follow “Include jobs without salary”.',
  showNotOnBoard: "By default the list leaves out ads the company's board no longer lists in the latest complete check (Not in latest search, Closed), and so does the ranking. Turn this on to see them. An ad you saved or applied to always stays.",
  hideNoLongerListed: 'Hides jobs that have disappeared from the source since they were last seen. Jobs whose status is unknown stay, and so do jobs outside your places or needing a visa.',
  contractType: 'The contract wording the ad’s text uses: contractor / B2B / freelance words, employment words, both, or neither. It is wording that was detected, not a finding that an ad accepts only one form, and it changes no score and blocks nothing. An ad not scored since this was added matches none of the values until Recalculate scores.',
  hideNeedsVisa: 'Hides jobs whose work-authorization state is “Sponsorship refused” (the ad refuses to sponsor a permit, or requires a right to work you do not hold, with a quote from the ad). “Unconfirmed” jobs stay: silence is not refusal.',
}
