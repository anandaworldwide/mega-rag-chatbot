<?php

use Brain\Monkey\Functions;

/**
 * Regression: aichatbot_send_error_email nonce, rate limit, and field caps.
 */
class SendErrorEmailSecurityTest extends PluginTestCase {
    private function stubAdminEmails() {
        Functions\when('get_option')->alias(static function ($key, $default = false) {
            if ($key === 'aichatbot_admin_emails') {
                return 'ops@example.test';
            }
            return $default;
        });
    }

    /**
     * @param array $post Extra POST fields.
     * @return JsonResponseException
     */
    private function postErrorEmail($post) {
        $nonce = aichatbot_create_chat_nonce();
        $_REQUEST['nonce'] = $nonce;
        $_POST = array_merge(array('nonce' => $nonce), $post);
        return $this->captureJson('aichatbot_ajax_send_error_email');
    }

    public function test_missing_nonce_returns_403_and_does_not_send_mail() {
        unset($_REQUEST['nonce'], $_POST['nonce']);

        $response = $this->captureJson('aichatbot_ajax_send_error_email');

        $this->assertSame(403, $response->status);
        $this->assertSame(0, $this->wpMailCalls);
    }

    public function test_over_rate_limit_returns_429_and_does_not_send_mail() {
        $nonce = aichatbot_create_chat_nonce();
        $_REQUEST['nonce'] = $nonce;
        $_POST['nonce'] = $nonce;
        $_POST['error_type'] = 'API Error';
        $_POST['error_message'] = 'boom';

        $key = aichatbot_error_email_rate_limit_key(aichatbot_error_email_client_ip());
        $this->transients[$key] = aichatbot_error_email_rate_limit_max();

        $response = $this->captureJson('aichatbot_ajax_send_error_email');

        $this->assertSame(429, $response->status);
        $this->assertSame('rate_limited', $response->code());
        $this->assertSame(0, $this->wpMailCalls);
    }

    public function test_field_length_caps_are_enforced() {
        $max = aichatbot_error_email_field_max_lengths();
        $this->assertSame(100, $max['error_type']);
        $this->assertSame(1000, $max['error_message']);
        $this->assertSame(2000, $max['error_stack']);
        $this->assertSame(500, $max['user_message']);
        $this->assertSame(300, $max['user_agent']);
        $this->assertSame(500, $max['current_url']);
        $this->assertSame(80, $max['timestamp']);
        $this->assertSame(4000, aichatbot_error_email_body_max_length());
        $this->assertSame(5, aichatbot_error_email_rate_limit_max());

        $capped = aichatbot_sanitize_error_email_fields(array(
            'error_type' => str_repeat('T', 250),
            'error_message' => str_repeat('M', 1500),
            'error_stack' => str_repeat('S', 3000),
            'user_message' => str_repeat('U', 800),
            'user_agent' => str_repeat('A', 400),
            'current_url' => 'https://example.com/' . str_repeat('p', 600),
            'timestamp' => str_repeat('0', 120),
        ));

        $this->assertSame(100, strlen($capped['error_type']));
        $this->assertSame(1000, strlen($capped['error_message']));
        $this->assertSame(2000, strlen($capped['error_stack']));
        $this->assertSame(500, strlen($capped['user_message']));
        $this->assertSame(300, strlen($capped['user_agent']));
        $this->assertLessThanOrEqual(500, strlen($capped['current_url']));
        $this->assertSame(80, strlen($capped['timestamp']));
        $this->assertSame(10, $max['http_status']);
        $this->assertSame(100, $max['content_type']);
        $this->assertSame(120, $max['route']);
    }

    public function test_handler_ops_mail_omits_question_message_stack_and_key() {
        $this->stubAdminEmails();

        $question = 'How do I meditate?';
        $message = 'Chatbot stream failed during token fetch';
        $stack = "Error: Token sign failed\n    at sendErrorEmail (chatbot.js:42:3)";
        $key = 'sk-live-AAAABBBBCCCCDDDD1111222233334444';

        $response = $this->postErrorEmail(array(
            'error_type' => 'provider credit or quota exhausted',
            'error_message' => $message . ' ' . $key,
            'error_stack' => $stack,
            'user_message' => $question,
        ));

        $this->assertSame(200, $response->status);
        $this->assertSame(1, $this->wpMailCalls);
        $subject = $this->wpMailLast['subject'];
        $body = $this->wpMailLast['body'];
        $mail = $subject . "\n" . $body;
        $this->assertSame('provider credit or quota exhausted', $subject);
        $this->assertStringContainsString(
            'Next step: Add credits or raise the spending limit for the LLM provider.',
            $body
        );
        $this->assertStringNotContainsString($question, $mail);
        $this->assertStringNotContainsString($message, $mail);
        $this->assertStringNotContainsString($stack, $mail);
        $this->assertStringNotContainsString($key, $mail);
    }

    public function test_handler_ops_mail_rejects_crlf_html_and_long_text_in_posted_fields() {
        $this->stubAdminEmails();

        $crlf = "\r\nBcc: evil@example.com";
        $html = '<script>alert(1)</script><b>bold-visitor</b>';
        $long = str_repeat('Z', 5000);
        $poison = $html . $crlf . $long;
        $visitor_time = '1999-01-01T00:00:00.000Z';

        $fields = array(
            'error_type',
            'error_message',
            'error_stack',
            'user_message',
            'user_agent',
            'current_url',
            'timestamp',
            'http_status',
            'content_type',
            'route',
        );
        $post = array();
        foreach ($fields as $field) {
            $post[$field] = 'quota ' . $poison;
        }
        $post['error_type'] = 'quota exhausted' . $poison;
        $post['http_status'] = '999' . $poison;
        $post['route'] = '/api/evil' . $poison;
        $post['timestamp'] = $visitor_time . $poison;
        $post['content_type'] = 'text/html' . $poison;

        $before = gmdate('Y-m-d\TH:i:s');
        $response = $this->postErrorEmail($post);
        $after = gmdate('Y-m-d\TH:i:s');

        $this->assertSame(200, $response->status);
        $this->assertSame(1, $this->wpMailCalls);
        $subject = $this->wpMailLast['subject'];
        $body = $this->wpMailLast['body'];
        $mail = $subject . "\n" . $body;

        $this->assertSame('Unknown Error', $subject);
        $this->assertStringNotContainsString("\r", $subject);
        $this->assertStringNotContainsString("\n", $subject);
        $this->assertStringNotContainsString("\r", $body);
        $this->assertStringNotContainsString('Bcc:', $mail);
        $this->assertStringNotContainsString('evil@example.com', $mail);
        $this->assertStringNotContainsString('<script>', $mail);
        $this->assertStringNotContainsString('bold-visitor', $mail);
        $this->assertStringNotContainsString($long, $mail);
        $this->assertStringNotContainsString($visitor_time, $mail);
        $this->assertStringNotContainsString('/api/evil', $mail);
        $this->assertStringNotContainsString(
            'Add credits or raise the spending limit for the LLM provider.',
            $body
        );
        $this->assertStringContainsString('Next step: Investigate the error type and recent logs at this time.', $body);
        $this->assertMatchesRegularExpression('/Time \(UTC\): \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.000Z/', $body);

        if (preg_match('/Time \(UTC\): (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})\.000Z/', $body, $match)) {
            $this->assertGreaterThanOrEqual($before, $match[1]);
            $this->assertLessThanOrEqual($after, $match[1]);
        }
    }

    public function test_ops_email_copy_is_specific_and_omits_question_and_secrets() {
        $question = 'How do I meditate?';
        $secret = 'sk-live-super-secret-quota-key-1234567890';
        $quota = aichatbot_build_ops_error_email(
            array(
                'error_type' => 'provider credit or quota exhausted',
                'timestamp' => '2026-12-14T17:32:00.000Z',
                'user_message' => $question,
                'error_message' => $secret,
            ),
            'test-public',
            'vivek.example.test'
        );
        $this->assertSame('provider credit or quota exhausted', $quota['subject']);
        $this->assertStringContainsString('Add credits or raise the spending limit for the LLM provider.', $quota['body']);
        $this->assertMatchesRegularExpression('/Time \(UTC\): \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.000Z/', $quota['body']);
        $this->assertStringNotContainsString('2026-12-14T17:32:00.000Z', $quota['body']);
        $this->assertStringNotContainsString($question, $quota['body']);
        $this->assertStringNotContainsString($secret, $quota['body']);

        $token = aichatbot_build_ops_error_email(
            array(
                'error_type' => 'WordPress token endpoint blocked',
                'http_status' => '403',
                'content_type' => 'text/html',
                'timestamp' => '2026-12-14T17:32:00.000Z',
                'user_message' => $question,
            ),
            'wordpress',
            'www.example.test'
        );
        $this->assertSame('WordPress token endpoint blocked (HTTP 403, text/html)', $token['subject']);
        $this->assertStringContainsString('Check Cloudflare WAF and security events for admin-ajax.php at this time.', $token['body']);
        $this->assertStringNotContainsString($question, $token['subject'] . $token['body']);

        $backend = aichatbot_build_ops_error_email(
            array(
                'error_type' => 'backend 5xx',
                'http_status' => '502',
                'route' => '/api/chat/v1',
                'timestamp' => '2026-12-14T17:32:00.000Z',
                'user_message' => $question,
            ),
            'wordpress',
            'www.example.test'
        );
        $this->assertSame('backend 5xx (HTTP 502, /api/chat/v1)', $backend['subject']);
        $this->assertStringContainsString('Check the Vercel logs for /api/chat/v1 at this time.', $backend['body']);
        $this->assertStringNotContainsString($question, $backend['body']);
    }

    public function test_client_ip_uses_remote_addr_unless_remote_is_a_trusted_proxy() {
        $spoofed = aichatbot_error_email_client_ip(
            array(
                'REMOTE_ADDR' => '203.0.113.10',
                'HTTP_X_FORWARDED_FOR' => '198.51.100.20',
            ),
            array()
        );
        $this->assertSame('203.0.113.10', $spoofed);

        $via_proxy = aichatbot_error_email_client_ip(
            array(
                'REMOTE_ADDR' => '10.0.0.1',
                'HTTP_X_FORWARDED_FOR' => '198.51.100.20, 203.0.113.50',
            ),
            array('10.0.0.1')
        );
        $this->assertSame('203.0.113.50', $via_proxy);

        $all_trusted = aichatbot_error_email_client_ip(
            array(
                'REMOTE_ADDR' => '10.0.0.1',
                'HTTP_X_FORWARDED_FOR' => '10.0.0.2, 10.0.0.1',
            ),
            array('10.0.0.1', '10.0.0.2')
        );
        $this->assertSame('10.0.0.1', $all_trusted);
    }

    public function test_xff_spoofed_real_keys_on_real_and_rotating_spoof_does_not_reset_limit() {
        Functions\when('apply_filters')->alias(static function ($hook, $value) {
            if ($hook === 'aichatbot_trusted_proxy_ips') {
                return array('10.0.0.1');
            }
            return $value;
        });

        $trusted = array('10.0.0.1');
        $real = '203.0.113.50';
        $spoofed = '198.51.100.20';
        $rotated_spoof = '192.0.2.1';

        $this->assertSame(
            $real,
            aichatbot_error_email_client_ip(
                array(
                    'REMOTE_ADDR' => '10.0.0.1',
                    'HTTP_X_FORWARDED_FOR' => $spoofed . ', ' . $real,
                ),
                $trusted
            )
        );
        $this->assertSame(
            $real,
            aichatbot_error_email_client_ip(
                array(
                    'REMOTE_ADDR' => '10.0.0.1',
                    'HTTP_X_FORWARDED_FOR' => $rotated_spoof . ', ' . $real,
                ),
                $trusted
            )
        );
        $this->assertSame(
            aichatbot_error_email_rate_limit_key($real),
            aichatbot_error_email_rate_limit_key(
                aichatbot_error_email_client_ip(
                    array(
                        'REMOTE_ADDR' => '10.0.0.1',
                        'HTTP_X_FORWARDED_FOR' => $rotated_spoof . ', ' . $real,
                    ),
                    $trusted
                )
            )
        );

        $this->transients[aichatbot_error_email_rate_limit_key($real)] = aichatbot_error_email_rate_limit_max();

        $nonce = aichatbot_create_chat_nonce();
        $_REQUEST['nonce'] = $nonce;
        $_POST['nonce'] = $nonce;
        $_POST['error_type'] = 'API Error';
        $_POST['error_message'] = 'boom';
        $_SERVER['REMOTE_ADDR'] = '10.0.0.1';
        $_SERVER['HTTP_X_FORWARDED_FOR'] = $rotated_spoof . ', ' . $real;

        $response = $this->captureJson('aichatbot_ajax_send_error_email');

        $this->assertSame(429, $response->status);
        $this->assertSame('rate_limited', $response->code());
        $this->assertSame(0, $this->wpMailCalls);
    }
}
