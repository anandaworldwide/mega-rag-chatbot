<?php
/**
 * CLI regression checks for error-email flood controls.
 * Run: php error-email-security.test.php
 */
require_once __DIR__ . '/error-email-security.php';

$failures = 0;

function expect_true($condition, $message) {
    global $failures;
    if (!$condition) {
        fwrite(STDERR, "FAIL: {$message}\n");
        $failures++;
    }
}

expect_true(aichatbot_cap_text(str_repeat('a', 20), 5) === 'aaaaa', 'cap_text truncates');
expect_true(aichatbot_cap_text(null, 10) === '', 'cap_text rejects non-strings');
expect_true(aichatbot_cap_text('short', 100) === 'short', 'cap_text keeps short text');
expect_true(aichatbot_should_rate_limit_error_email(5) === true, '5 per hour is limited');
expect_true(aichatbot_should_rate_limit_error_email(4) === false, '4 per hour is allowed');
expect_true(aichatbot_should_rate_limit_error_email(0) === false, '0 is allowed');
expect_true(aichatbot_error_email_rate_limit_max() === 5, 'max is a few per hour');
expect_true(aichatbot_error_email_body_max_length() === 4000, 'body cap is 4000');
expect_true(aichatbot_error_email_field_max_lengths()['error_stack'] === 2000, 'stack cap is 2000');
expect_true(strpos(aichatbot_error_email_rate_limit_key('1.2.3.4'), 'aichatbot_err_email_') === 0, 'transient key is per IP');
expect_true(
    aichatbot_error_email_rate_limit_key('1.2.3.4') !== aichatbot_error_email_rate_limit_key('5.6.7.8'),
    'different IPs get different keys'
);

$direct = aichatbot_error_email_client_ip(
    array(
        'REMOTE_ADDR' => '10.0.0.8',
        'HTTP_X_FORWARDED_FOR' => '198.51.100.20',
    ),
    array()
);
expect_true($direct === '10.0.0.8', 'untrusted hop uses REMOTE_ADDR and ignores X-Forwarded-For');

$via_proxy = aichatbot_error_email_client_ip(
    array(
        'REMOTE_ADDR' => '10.0.0.1',
        'HTTP_X_FORWARDED_FOR' => '198.51.100.20, 203.0.113.50',
    ),
    array('10.0.0.1')
);
expect_true($via_proxy === '203.0.113.50', 'trusted proxy uses the right-most untrusted XFF hop');

$all_trusted = aichatbot_error_email_client_ip(
    array(
        'REMOTE_ADDR' => '10.0.0.1',
        'HTTP_X_FORWARDED_FOR' => '10.0.0.2, 10.0.0.1',
    ),
    array('10.0.0.1', '10.0.0.2')
);
expect_true($all_trusted === '10.0.0.1', 'all-trusted XFF falls back to REMOTE_ADDR');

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
expect_true($quota['subject'] === 'provider credit or quota exhausted', 'quota subject is the failure type');
expect_true(strpos($quota['body'], 'Failure type: provider credit or quota exhausted') !== false, 'quota body names failure type');
expect_true(strpos($quota['body'], 'Site: test-public (vivek.example.test)') !== false, 'quota body names site');
expect_true(preg_match('/Time \(UTC\): \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.000Z/', $quota['body']) === 1, 'quota body names server UTC time');
expect_true(strpos($quota['body'], '2026-12-14T17:32:00.000Z') === false, 'quota body ignores visitor timestamp');
expect_true(strpos($quota['body'], 'Add credits or raise the spending limit for the LLM provider.') !== false, 'quota next step');
expect_true(strpos($quota['body'], $question) === false, 'quota body omits question text');
expect_true(strpos($quota['body'], $secret) === false, 'quota body omits secrets');

$token = aichatbot_build_ops_error_email(
    array(
        'error_type' => 'WordPress token endpoint blocked',
        'http_status' => '403',
        'content_type' => 'text/html',
        'timestamp' => '2026-12-14T17:32:00.000Z',
        'user_message' => $question,
        'error_message' => $secret,
    ),
    'wordpress',
    'www.example.test'
);
expect_true(
    $token['subject'] === 'WordPress token endpoint blocked (HTTP 403, text/html)',
    'token subject includes status and content type'
);
expect_true(strpos($token['body'], 'Check Cloudflare WAF and security events for admin-ajax.php at this time.') !== false, 'token next step');
expect_true(strpos($token['body'], $question) === false, 'token body omits question text');
expect_true(strpos($token['subject'] . $token['body'], $secret) === false, 'token email omits secrets');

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
expect_true($backend['subject'] === 'backend 5xx (HTTP 502, /api/chat/v1)', '5xx subject includes status and route');
expect_true(strpos($backend['body'], 'Check the Vercel logs for /api/chat/v1 at this time.') !== false, '5xx next step');
expect_true(strpos($backend['body'], $question) === false, '5xx body omits question text');

if ($failures > 0) {
    fwrite(STDERR, "{$failures} assertion(s) failed\n");
    exit(1);
}

echo "OK\n";
exit(0);
