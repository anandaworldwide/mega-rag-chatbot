/** Default line next to the downvote comment field. Sites can override in config.json. */
export const DEFAULT_DOWNVOTE_FEEDBACK_HINT = "Your comments help us fix search results.";

/** Optional note after exhaustive list answers. All wording comes from site config. */
export interface ListCompletenessNoteConfig {
  enabled?: boolean;
  catalogUrl?: string;
  noteText?: string;
}

export interface HeaderConfig {
  logo: string;
  navItems: Array<{ label: string; path: string }>;
}

export interface FooterConfig {
  links: Array<{
    label: string;
    url: string;
    icon?: string;
  }>;
}

export interface AccessControlLevelConfig {
  key: string;
  label: string;
  value: number;
}

export type LibraryConfigEntry =
  | string
  | {
      name: string;
      weight?: number;
      /** Name of an env var that holds a comma-separated allow list. Omit to keep the library public. */
      accessEmailsEnv?: string;
    };

export interface AccessControlConfig {
  enabled?: boolean;
  levels: AccessControlLevelConfig[];
  defaultLevel?: number;
  superuserLevel?: number;
  manualAssignmentCaps?: {
    userAdminMaxLevel?: number;
    superuserMaxLevel?: number;
  };
  salesforceOnlyLevels?: number[];
  originUrl?: string;
}

export interface SiteConfig {
  siteId: string;
  shortname: string;
  name: string;
  tagline: string;
  greeting: string;
  emailGreeting?: string;
  parent_site_url: string;
  parent_site_name: string;
  help_url: string;
  help_text: string;
  allowedFrontEndDomains?: string[]; // Array of allowed domains for CORS, supports * wildcards (e.g. "*.example.com")
  collectionConfig: {
    [key: string]: string;
  };
  libraryMappings: {
    [key: string]: {
      displayName: string;
      url: string;
    };
  };
  enableSuggestedQueries: boolean;
  enableMediaTypeSelection: boolean;
  enableAuthorSelection: boolean;
  enableAutoAuthorScope?: boolean;
  authorScopeBlend?: {
    /** Multiplicative score boost δ for Master/Swami docs in auto blend: score × (1 + δ). Default 0.2. */
    masterSwamiBoost?: number;
    /** Lower boost when the LLM scope hint is broad. Default 0.08. */
    broadMasterSwamiBoost?: number;
  };
  /** Minimum Pinecone cosine similarity for chat retrieval; omit to disable relevance cutoff. */
  minRetrievalScore?: number;
  authorAliases?: Record<string, string>;
  enableTitleScopeSelection?: boolean;
  welcome_popup_heading: string;
  other_visitors_reference: string;
  loginImage: string | null;
  chatPlaceholder?: string;
  header: HeaderConfig;
  footer: FooterConfig;
  requireLogin: boolean;
  allowTemporarySessions: boolean;
  allowAllAnswersPage: boolean;
  queriesPerUserPerDay: number;
  showSourceContent: boolean;
  showVoting: boolean;
  includedLibraries?: LibraryConfigEntry[];
  enabledMediaTypes?: ("text" | "audio" | "youtube")[];
  /**
   * Short line next to the downvote comment field.
   * Default: "Your comments help us fix search results."
   */
  downvoteFeedbackHint?: string;
  hideSources?: boolean;
  defaultNumSources?: number;
  temperature?: number; // Added for LLM temperature setting
  modelName?: string; // Added for LLM model selection
  showRelatedQuestions?: boolean; // Added to control visibility of related questions
  enableGeoAwareness?: boolean; // Added for geo-awareness functionality
  /**
   * Run a location-vs-metaphor check in parallel with retrieval.
   * Site config only. No env var override.
   */
  enableGeographicLocationCheck?: boolean;
  enableRetrievalTools?: boolean; // Allow the answer model to request adjacent/additional RAG sources
  /**
   * Optional. Default is false when omitted.
   * Clients send streamFollowUp on /api/chat/v1 when this flag is true.
   * Site config only. No environment variable.
   */
  enableFollowUpStreaming?: boolean;
  /**
   * Optional. Default is off when omitted.
   * When enabled is true, the server appends noteText after an exhaustive list answer.
   * catalogUrl is the full-catalog link. Put {catalogUrl} in noteText to insert that URL.
   * Site config only. No environment variable.
   */
  listCompletenessNote?: ListCompletenessNoteConfig;
  /**
   * Optional. Default is false when omitted.
   * When true, content filter controls sit in a closed Advanced drawer.
   * Site config only. No environment variable.
   */
  collapseFiltersInAdvancedDrawer?: boolean;
  feedbackIcon?: string; // Site-specific feedback button icon
  redirectMappings?: {
    // Added for code-based redirect tracking
    [code: string]: {
      url: string;
      event: string;
      description: string;
    };
  };
  accessRequestNoteLabel?: string; // Label text for reference note field in access request form (deprecated, use accessRequestConfig.noteLabel)
  accessRequestConfig?: {
    noteLabel?: string; // Label text for reference note field
    showKnowsAdminQuestion?: boolean; // Show "Does this admin know you?" checkbox
    unknownAdminFields?: {
      nearestCenter?: {
        label: string;
        type: "select" | "text";
        options?: string[]; // For select type
        placeholder?: string; // For text type
        required?: boolean;
      };
      connectionHistory?: {
        label: string;
        placeholder?: string;
        required?: boolean;
      };
    };
  };
  adminAccessGuidelines?: string; // Site-specific guidelines for who can access the chatbot (shown in admin panel)
  /**
   * Reminder schedule for pending access-request emails.
   * Site config only. No environment variable.
   * Defaults: firstDelayHours 24, secondDelayHours 72, maxCount 2.
   */
  accessRequestReminders?: {
    firstDelayHours?: number;
    secondDelayHours?: number;
    maxCount?: number;
  };
  enableNpsSurveyEmail?: boolean; // Whether to send NPS survey emails to users (requires requireLogin: true)
  enableOnboardingEmails?: boolean; // Whether to send onboarding drip emails (requires requireLogin: true)
  enableReengagementEmails?: boolean; // Whether to send re-engagement emails (requires requireLogin: true)
  enableSpecialDayEmails?: boolean; // Whether to send special day/holiday emails (requires requireLogin: true)
  enableEmailBlacklist?: boolean; // Whether login sites enforce/administer the S3-backed email blacklist
  enableWhatsNew?: boolean; // Whether this site has a whats-new.json data file
  enableApplySuggestions?: boolean; // Whether post-answer follow-ups include the Apply lane
  enableSalesforceAccessNotice?: boolean; // Development-only notice for Salesforce access rollout status
  accessControl?: AccessControlConfig;
  /** Optional login happy-path check. Enabled sites run on the GitHub Actions schedule. */
  happyPathCheck?: {
    enabled?: boolean;
    productionBaseUrl?: string;
    productionHosts?: string[];
    requesterName?: string;
    testEmail?: string;
    /** Full name of the expected approver. Required when enabled is true. */
    expectedApproverName?: string;
  };
}
