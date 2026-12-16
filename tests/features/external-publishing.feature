Feature: External publishing body preparation
  As the blog owner
  I want the DEV.to draft body to carry only absolute site URLs and to re-sync on re-run
  So that evidence links resolve on dev.to and content fixes reach the existing draft

  Rule: Site-internal references must be absolute in the exported draft body

  Scenario: Root-relative evidence links are absolutized against the public base URL
    Given a post body containing a markdown link to /evidence/p0d2g/README.md
    When the post is prepared for DEV.to publication
    Then the link target must become https://wintrover.github.io/evidence/p0d2g/README.md
    And no markdown link target starting with a single / may remain in the prepared body

  Scenario: Anchors, absolute URLs, protocol-relative URLs and document-relative links are untouched
    Given a post body containing links to #section, https://example.com/x, //example.com/x, ./local.md and ../up/local.md
    When the post is prepared for DEV.to publication
    Then every one of those link targets must remain exactly as written

  Scenario: Image references keep their existing absolute URL conversion
    Given a post body containing a markdown image and an HTML img with site-relative src
    When the post is prepared for DEV.to publication
    Then both image sources must be absolute URLs under the public base URL

  Rule: Re-running Draft One re-syncs the existing draft

  Scenario: An existing draft is refreshed by PUT on the same article id
    Given an existing DEV.to draft matching the post canonical URL
    When Draft One runs again for the same post
    Then the draft must be updated via PUT on the same article id
    And the PUT payload must keep published false and carry the absolutized body markdown
    And no new POST request may be made
    And the run must end with state draft_verified, observed draft true and observed published false

  Scenario: A 5xx draft refresh failure ends unknown without automatic retry writes
    Given an existing DEV.to draft matching the post canonical URL
    And the draft refresh PUT responding with 5xx
    When Draft One runs again for the same post
    Then the run must end with state unknown
    And no automatic retry POST or PUT may follow

  Scenario: A renamed draft is adopted by title instead of duplicated
    Given an existing draft whose canonical URL no longer matches the post
    And the draft title equals the post title
    And the draft is not published
    When Draft One runs for the renamed post
    Then the draft must be adopted and updated via PUT on the same article id
    And no new POST request may be made
    And a published article with the same title must not be adopted

  Rule: Combined DEV.to drafts use two English posts without changing the blog

  Scenario: The representative post refreshes one existing private draft with both posts
    Given two English posts registered as a DEV.to combined draft
    And an existing unpublished DEV.to article matching the representative canonical URL
    When Draft One runs for the representative post
    Then the existing article id must be updated via PUT with the registered combined title and description
    And the PUT payload must keep published false and carry one References section and renumbered sections from both posts
    And the combined body must keep both original post links
    And no new POST request may be made
    And the run must end with state draft_verified, observed draft true and observed published false

  Scenario: The companion post cannot create or update a separate DEV.to draft
    Given two English posts registered as a DEV.to combined draft
    When Draft One runs for the companion post
    Then the run must end with state failed
    And no DEV.to list, POST or PUT request may be made

  Scenario: An unconfirmed combined title or body is not accepted as verified
    Given an existing unpublished DEV.to article matching the representative canonical URL
    And the authenticated article list still shows a different title or body after the PUT
    When Draft One runs for the representative post
    Then the run must end with state unknown
    And observed draft must not be true

  Scenario: References and section numbers are combined deterministically
    Given two prepared post bodies that each have a References section and numbered sections
    When the DEV.to combined body is composed
    Then duplicate reference items must appear once
    And section headings must be numbered consecutively across both posts
