import {
  getSiteName,
  getShortname,
  getTagline,
  getParentSiteUrl,
  getParentSiteName,
  getGreeting,
  getLibraryMappings,
  getEnableSuggestedQueries,
  getEnableMediaTypeSelection,
  getEnableAuthorSelection,
  getWelcomePopupHeading,
  getOtherVisitorsReference,
  getLoginImage,
  getChatPlaceholder,
  getHeaderConfig,
  getFooterConfig,
  getRequireLogin,
  getAllowTemporarySessions,
  getAllowAllAnswersPage,
  getEnabledMediaTypes,
  getCollectionsConfig,
  getShowRelatedQuestions,
  getEnableAutoAuthorScope,
  getDefaultCollectionKey,
  getEnableFollowUpStreaming,
  getShowSourcesBelowAnswer,
  getEnableConversationStarring,
  getCollapseFiltersInAdvancedDrawer,
  getHasContentFilters,
} from "@/utils/client/siteConfig";
import { SiteConfig } from "@/types/siteConfig";

describe("siteConfig utils", () => {
  const mockSiteConfig: SiteConfig = {
    siteId: "test-site",
    name: "Test Site",
    shortname: "Test",
    tagline: "Test Tagline",
    parent_site_url: "https://test.com",
    parent_site_name: "Parent Site",
    help_url: "https://help.test.com",
    help_text: "Get help here",
    greeting: "Test Greeting",
    collectionConfig: { test: "test" },
    libraryMappings: {
      test: {
        displayName: "Test Library",
        url: "https://library.test.com",
      },
    },
    enableSuggestedQueries: true,
    enableMediaTypeSelection: true,
    enableAuthorSelection: true,
    welcome_popup_heading: "Test Welcome",
    other_visitors_reference: "test visitors",
    loginImage: "test.jpg",
    chatPlaceholder: "Test placeholder",
    header: {
      logo: "logo.png",
      navItems: [{ label: "Test", path: "/test" }],
    },
    footer: {
      links: [{ label: "Test", url: "/test" }],
    },
    requireLogin: false,
    allowTemporarySessions: true,
    allowAllAnswersPage: true,
    queriesPerUserPerDay: 100,
    enabledMediaTypes: ["text", "audio"],
  };

  describe("with null config", () => {
    it("returns default values when config is null", () => {
      expect(getSiteName(null)).toBe("The AI Chatbot");
      expect(getShortname(null)).toBe("AI Chatbot");
      expect(getTagline(null)).toBe("Explore, Discover, Learn");
      expect(getParentSiteUrl(null)).toBe("");
      expect(getParentSiteName(null)).toBe("");
      expect(getGreeting(null)).toBe("Hello! How can I assist you today?");
      expect(getLibraryMappings(null)).toEqual({});
      expect(getEnableSuggestedQueries(null)).toBe(false);
      expect(getEnableMediaTypeSelection(null)).toBe(false);
      expect(getEnableAuthorSelection(null)).toBe(false);
      expect(getWelcomePopupHeading(null)).toBe("Welcome!");
      expect(getOtherVisitorsReference(null)).toBe("other visitors");
      expect(getLoginImage(null)).toBe(null);
      expect(getChatPlaceholder(null)).toBe("");
      expect(getHeaderConfig(null)).toEqual({ logo: "", navItems: [] });
      expect(getFooterConfig(null)).toEqual({ links: [] });
      expect(getRequireLogin(null)).toBe(true);
      expect(getAllowTemporarySessions(null)).toBe(false);
      expect(getAllowAllAnswersPage(null)).toBe(false);
      expect(getEnabledMediaTypes(null)).toEqual(["text", "audio", "youtube"]);
      expect(getCollectionsConfig(null)).toEqual({});
      expect(getShowRelatedQuestions(null)).toBe(true);
      expect(getEnableAutoAuthorScope(null)).toBe(false);
      expect(getDefaultCollectionKey(null)).toBe("whole_library");
      expect(getEnableFollowUpStreaming(null)).toBe(false);
      expect(getShowSourcesBelowAnswer(null)).toBe(false);
      expect(getEnableConversationStarring(null)).toBe(true);
      expect(getCollapseFiltersInAdvancedDrawer(null)).toBe(false);
      expect(getHasContentFilters(null)).toBe(false);
    });
  });

  describe("with valid config", () => {
    it("returns configured values when config is provided", () => {
      expect(getSiteName(mockSiteConfig)).toBe("Test Site");
      expect(getShortname(mockSiteConfig)).toBe("Test");
      expect(getTagline(mockSiteConfig)).toBe("Test Tagline");
      expect(getParentSiteUrl(mockSiteConfig)).toBe("https://test.com");
      expect(getParentSiteName(mockSiteConfig)).toBe("Parent Site");
      expect(getGreeting(mockSiteConfig)).toBe("Test Greeting");
      expect(getLibraryMappings(mockSiteConfig)).toEqual({
        test: {
          displayName: "Test Library",
          url: "https://library.test.com",
        },
      });
      expect(getEnableSuggestedQueries(mockSiteConfig)).toBe(true);
      expect(getEnableMediaTypeSelection(mockSiteConfig)).toBe(true);
      expect(getEnableAuthorSelection(mockSiteConfig)).toBe(true);
      expect(getWelcomePopupHeading(mockSiteConfig)).toBe("Test Welcome");
      expect(getOtherVisitorsReference(mockSiteConfig)).toBe("test visitors");
      expect(getLoginImage(mockSiteConfig)).toBe("test.jpg");
      expect(getChatPlaceholder(mockSiteConfig)).toBe("Test placeholder");
      expect(getHeaderConfig(mockSiteConfig)).toEqual({
        logo: "logo.png",
        navItems: [{ label: "Test", path: "/test" }],
      });
      expect(getFooterConfig(mockSiteConfig)).toEqual({
        links: [{ label: "Test", url: "/test" }],
      });
      expect(getRequireLogin(mockSiteConfig)).toBe(false);
      expect(getAllowTemporarySessions(mockSiteConfig)).toBe(true);
      expect(getAllowAllAnswersPage(mockSiteConfig)).toBe(true);
      expect(getEnabledMediaTypes(mockSiteConfig)).toEqual(["text", "audio"]);
      expect(getCollectionsConfig(mockSiteConfig)).toEqual({ test: "test" });
    });
  });

  describe("auto author scope helpers", () => {
    it("returns auto as default collection when enableAutoAuthorScope is true", () => {
      const autoConfig = {
        ...mockSiteConfig,
        enableAutoAuthorScope: true,
        collectionConfig: {
          auto: "Auto (recommended)",
          master_swami: "Master and Swami",
          whole_library: "All authors",
        },
      } as SiteConfig;

      expect(getEnableAutoAuthorScope(autoConfig)).toBe(true);
      expect(getDefaultCollectionKey(autoConfig)).toBe("auto");
    });

    it("returns first collection key when auto author scope is disabled", () => {
      const config = {
        ...mockSiteConfig,
        collectionConfig: {
          master_swami: "Master and Swami",
          whole_library: "All authors",
        },
      } as SiteConfig;

      expect(getEnableAutoAuthorScope(config)).toBe(false);
      expect(getDefaultCollectionKey(config)).toBe("master_swami");
    });
  });

  describe("follow-up streaming flag", () => {
    it("returns true only when enableFollowUpStreaming is true", () => {
      expect(getEnableFollowUpStreaming({ ...mockSiteConfig, enableFollowUpStreaming: true })).toBe(true);
      expect(getEnableFollowUpStreaming({ ...mockSiteConfig, enableFollowUpStreaming: false })).toBe(false);
      expect(getEnableFollowUpStreaming({ ...mockSiteConfig, enableFollowUpStreaming: undefined })).toBe(false);
      expect(getEnableFollowUpStreaming(mockSiteConfig)).toBe(false);
    });
  });

  describe("sources below answer flag", () => {
    it("returns true only when showSourcesBelowAnswer is true", () => {
      expect(getShowSourcesBelowAnswer({ ...mockSiteConfig, showSourcesBelowAnswer: true })).toBe(true);
      expect(getShowSourcesBelowAnswer({ ...mockSiteConfig, showSourcesBelowAnswer: false })).toBe(false);
      expect(getShowSourcesBelowAnswer({ ...mockSiteConfig, showSourcesBelowAnswer: undefined })).toBe(false);
      expect(getShowSourcesBelowAnswer(mockSiteConfig)).toBe(false);
    });
  });

  describe("conversation starring flag", () => {
    it("defaults to on when omitted so current sites keep starring", () => {
      expect(getEnableConversationStarring(null)).toBe(true);
      expect(getEnableConversationStarring(mockSiteConfig)).toBe(true);
      expect(getEnableConversationStarring({ ...mockSiteConfig, enableConversationStarring: undefined })).toBe(true);
      expect(getEnableConversationStarring({ ...mockSiteConfig, enableConversationStarring: true })).toBe(true);
      expect(getEnableConversationStarring({ ...mockSiteConfig, enableConversationStarring: false })).toBe(false);
    });
  });

  describe("collapse filters in Advanced drawer flag", () => {
    it("defaults to off when omitted so current sites keep filters in the options row", () => {
      expect(getCollapseFiltersInAdvancedDrawer(null)).toBe(false);
      expect(getCollapseFiltersInAdvancedDrawer(mockSiteConfig)).toBe(false);
      expect(
        getCollapseFiltersInAdvancedDrawer({ ...mockSiteConfig, collapseFiltersInAdvancedDrawer: undefined })
      ).toBe(false);
      expect(getCollapseFiltersInAdvancedDrawer({ ...mockSiteConfig, collapseFiltersInAdvancedDrawer: false })).toBe(
        false
      );
      expect(getCollapseFiltersInAdvancedDrawer({ ...mockSiteConfig, collapseFiltersInAdvancedDrawer: true })).toBe(
        true
      );
    });
  });

  describe("has content filters", () => {
    it("is true when media, author, extra libraries, or source count is on", () => {
      expect(getHasContentFilters(mockSiteConfig)).toBe(true);
      expect(
        getHasContentFilters({
          ...mockSiteConfig,
          enableMediaTypeSelection: false,
          enableAuthorSelection: false,
          includedLibraries: ["a", "b"],
        })
      ).toBe(true);
      expect(
        getHasContentFilters({
          ...mockSiteConfig,
          enableMediaTypeSelection: false,
          enableAuthorSelection: false,
          includedLibraries: ["one"],
          showSourceCountSelector: true,
        })
      ).toBe(true);
    });

    it("is false when the site has no FilterDropdown controls", () => {
      expect(
        getHasContentFilters({
          ...mockSiteConfig,
          enableMediaTypeSelection: false,
          enableAuthorSelection: false,
          includedLibraries: ["one"],
          showSourceCountSelector: false,
        })
      ).toBe(false);
    });
  });

  describe("with partial config", () => {
    it("handles undefined properties gracefully", () => {
      const partialConfig: Partial<SiteConfig> = {
        siteId: "partial-site",
        name: "Partial Site",
      };

      expect(getSiteName(partialConfig as SiteConfig)).toBe("Partial Site");
      expect(getShortname(partialConfig as SiteConfig)).toBe("AI Chatbot");
      expect(getTagline(partialConfig as SiteConfig)).toBe("Explore, Discover, Learn");
      expect(getParentSiteUrl(partialConfig as SiteConfig)).toBe("");
      expect(getParentSiteName(partialConfig as SiteConfig)).toBe("");
      expect(getGreeting(partialConfig as SiteConfig)).toBe("Hello! How can I assist you today?");
      expect(getLibraryMappings(partialConfig as SiteConfig)).toEqual({});
      expect(getEnableSuggestedQueries(partialConfig as SiteConfig)).toBe(false);
      expect(getEnableMediaTypeSelection(partialConfig as SiteConfig)).toBe(false);
      expect(getEnableAuthorSelection(partialConfig as SiteConfig)).toBe(false);
      expect(getWelcomePopupHeading(partialConfig as SiteConfig)).toBe("Welcome!");
      expect(getOtherVisitorsReference(partialConfig as SiteConfig)).toBe("other visitors");
      expect(getLoginImage(partialConfig as SiteConfig)).toBe(null);
      expect(getChatPlaceholder(partialConfig as SiteConfig)).toBe("");
      expect(getHeaderConfig(partialConfig as SiteConfig)).toEqual({
        logo: "",
        navItems: [],
      });
      expect(getFooterConfig(partialConfig as SiteConfig)).toEqual({
        links: [],
      });
      expect(getRequireLogin(partialConfig as SiteConfig)).toBe(true);
      expect(getAllowTemporarySessions(partialConfig as SiteConfig)).toBe(false);
      expect(getAllowAllAnswersPage(partialConfig as SiteConfig)).toBe(false);
      expect(getEnabledMediaTypes(partialConfig as SiteConfig)).toEqual(["text", "audio", "youtube"]);
      expect(getCollectionsConfig(partialConfig as SiteConfig)).toEqual({});
    });
  });

  describe("edge cases", () => {
    it("handles empty strings properly", () => {
      const configWithEmptyStrings: Partial<SiteConfig> = {
        siteId: "empty-string-site",
        name: "",
        shortname: "",
        tagline: "",
        parent_site_url: "",
        parent_site_name: "",
        greeting: "",
        chatPlaceholder: "",
        welcome_popup_heading: "",
        other_visitors_reference: "",
      };

      expect(getSiteName(configWithEmptyStrings as SiteConfig)).toBe("");
      expect(getShortname(configWithEmptyStrings as SiteConfig)).toBe("");
      expect(getTagline(configWithEmptyStrings as SiteConfig)).toBe("");
      expect(getParentSiteUrl(configWithEmptyStrings as SiteConfig)).toBe("");
      expect(getParentSiteName(configWithEmptyStrings as SiteConfig)).toBe("");
      expect(getGreeting(configWithEmptyStrings as SiteConfig)).toBe("");
      expect(getWelcomePopupHeading(configWithEmptyStrings as SiteConfig)).toBe("");
      expect(getOtherVisitorsReference(configWithEmptyStrings as SiteConfig)).toBe("");
      expect(getChatPlaceholder(configWithEmptyStrings as SiteConfig)).toBe("");
    });

    it("handles empty arrays properly", () => {
      const configWithEmptyArrays: Partial<SiteConfig> = {
        siteId: "empty-arrays-site",
        enabledMediaTypes: [],
        header: { logo: "logo.png", navItems: [] },
        footer: { links: [] },
      };

      expect(getEnabledMediaTypes(configWithEmptyArrays as SiteConfig)).toEqual([]);
      expect(getHeaderConfig(configWithEmptyArrays as SiteConfig)).toEqual({
        logo: "logo.png",
        navItems: [],
      });
      expect(getFooterConfig(configWithEmptyArrays as SiteConfig)).toEqual({
        links: [],
      });
    });

    it("handles partial header and footer configs", () => {
      const partialHeaderFooter: Partial<SiteConfig> = {
        siteId: "partial-header-footer",
        header: { logo: "only-logo.png", navItems: [] },
        footer: { links: [] },
      };

      expect(getHeaderConfig(partialHeaderFooter as SiteConfig)).toEqual({
        logo: "only-logo.png",
        navItems: [],
      });
      expect(getFooterConfig(partialHeaderFooter as SiteConfig)).toEqual({
        links: [],
      });
    });
  });
});
