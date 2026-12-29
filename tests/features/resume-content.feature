Feature: Resume content integrity
  As a blog maintainer
  I want resume links and metadata to stay consistent
  So that resume navigation remains trustworthy

  Scenario: resume social linkedin uses canonical profile URL
    Given resume social links are defined in site config
    When linkedin link is rendered
    Then linkedin URL must use https://www.linkedin.com/in/<slug>/ format

  Scenario: resume meta title uses unified short label
    Given resume locale metadata is configured for both Korean and English
    When title fields are resolved for runtime and build fallback
    Then meta title and og title should use "resume" consistently

  Scenario: resume wintrover social github link uses personal profile
    Given resume social links are defined in site config
    When github link is rendered
    Then github URL must use https://github.com/wintrover format

  Scenario: resume project entry names the real Axiom project
    Given resume project entries are defined in korean and english locales
    When the axiom project entry is resolved
    Then title must be "Axiom" and the description must present the integrity proof engine for software logic
    And the project GitHub link must be https://github.com/Archright/Axiom

  Scenario: resume about copy centers on Axiom work
    Given resume about copy is defined in korean and english locales
    When the about content is resolved
    Then the copy must present Axiom as the current verification engine work
    And the copy must name its Z3 SMT bounded model checking, CEGAR loop, Lean 4 replay, and single CLI pipeline
    And the copy must not carry the former Electrical and Electronic Engineering background sentence
    And the copy must not carry the Intel developer program or LLM and computer vision project experience sentence
