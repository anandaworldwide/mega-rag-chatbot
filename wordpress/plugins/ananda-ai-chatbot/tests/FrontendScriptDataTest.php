<?php

/**
 * Localized widget strings for mid-answer retrieval status.
 */
class FrontendScriptDataTest extends PluginTestCase {
    public function test_localized_data_includes_retrieving_more_sources_status_text() {
        if (!function_exists('aichatbot_is_search_page')) {
            aichatbot_enqueue_assets();
        }

        $data = aichatbot_frontend_script_data('https://example.com', 16, 560, 600, '/chat', false, '');

        $this->assertSame(
            'Gathering additional sources...',
            $data['retrievingMoreSourcesStatusText']
        );
        $this->assertSame(
            AICHATBOT_RETRIEVING_MORE_SOURCES_STATUS_TEXT,
            $data['retrievingMoreSourcesStatusText']
        );
    }

    public function test_wp_localize_script_includes_retrieving_more_sources_status_text() {
        if (!function_exists('aichatbot_is_search_page')) {
            aichatbot_enqueue_assets();
        } else {
            $data = aichatbot_frontend_script_data('https://example.com', 16, 560, 600, '/chat', false, '');
            wp_localize_script('aichatbot-js', 'aichatbotData', $data);
        }

        $this->assertNotEmpty($this->localizedScripts);
        $found = false;
        foreach ($this->localizedScripts as $localized) {
            $this->assertSame('aichatbotData', $localized['object_name']);
            $this->assertArrayHasKey('retrievingMoreSourcesStatusText', $localized['data']);
            $this->assertSame(
                'Gathering additional sources...',
                $localized['data']['retrievingMoreSourcesStatusText']
            );
            $found = true;
        }
        $this->assertTrue($found);
    }
}
