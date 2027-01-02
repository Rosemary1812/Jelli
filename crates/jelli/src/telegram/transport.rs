//! Telegram places the token in both API and download URLs. Never forward a
//! reqwest error, a redirect, or Telegram's free-form description to the UI.
use super::{ApiError, Bot};
use reqwest::{
    blocking::{ClientBuilder, RequestBuilder, Response, multipart},
    redirect, retry,
};
use serde_json::Value;
use std::{io::Read, time::Duration};

const MIB: usize = 1024 * 1024;
const FILE_TIMEOUT: Duration = Duration::from_secs(45);
const TOPIC_UNAVAILABLE: &str = "Telegram 话题已关闭或不存在";

const MESSAGE_UNAVAILABLE: &str = "Telegram 消息已删除或不可编辑";
const MESSAGE_UNCHANGED: &str = "Telegram 消息内容未变化";

impl ApiError {
    pub(super) fn message_missing(&self) -> bool {
        self.code == 400 && self.message == MESSAGE_UNAVAILABLE
    }
    pub(super) fn topic_missing(&self) -> bool {
        self.code == 400 && self.message == TOPIC_UNAVAILABLE
    }
}

pub(super) struct Client {
    http: reqwest::blocking::Client,
    origin: String,
    token: String,
}

fn error(code: u16) -> ApiError {
    let message = match code {
        0 => "无法连接 Telegram，请检查网络和系统代理",
        300..=399 => "Telegram 请求被重定向，已停止连接",
        401 => "Telegram 令牌无效或已撤销",
        403 => "机器人无权访问此对话，请检查是否已屏蔽机器人",
        404 => "找不到 Telegram 资源，请检查令牌或文件",
        409 => "此机器人已被其他连接占用，请检查其他设备或 Webhook",
        413 => "文件或消息超出 Telegram 大小限制",
        429 => "Telegram 请求过于频繁，稍后重试",
        500..=599 => "Telegram 服务暂时不可用",
        _ => "Telegram 请求无效",
    };
    ApiError {
        code,
        retry_after: 0,
        message: message.into(),
    }
}

fn valid_token(token: &str) -> bool {
    let Some((id, secret)) = token.split_once(':') else {
        return false;
    };
    !id.starts_with('0')
        && id.bytes().all(|b| b.is_ascii_digit())
        && id.parse::<i64>().is_ok()
        && (32..=128).contains(&secret.len())
        && secret
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
}

fn builder() -> ClientBuilder {
    // reqwest's system-proxy feature also reads desktop settings when no
    // proxy environment variables are set. Keep retry decisions with the caller.
    reqwest::blocking::Client::builder()
        .redirect(redirect::Policy::none())
        .retry(retry::never())
        .connect_timeout(Duration::from_secs(6))
        .timeout(Duration::from_secs(15))
}

fn bounded(response: Response, limit: usize) -> Result<Vec<u8>, ApiError> {
    if response.content_length().is_some_and(|n| n > limit as u64) {
        return Err(error(413));
    }
    // Chunked responses and missing Content-Length must obey the same cap.
    let mut bytes = Vec::new();
    response
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| error(0))?;
    if bytes.len() > limit {
        return Err(error(413));
    }
    Ok(bytes)
}

fn api_failure(code: u16, json: &Value) -> ApiError {
    let mut failure = error(code);
    if code == 429 {
        failure.retry_after = json["parameters"]["retry_after"]
            .as_u64()
            .and_then(|s| u32::try_from(s).ok())
            .unwrap_or(1)
            .max(1) as u64;
    } else if code == 400 {
        // Both Bot API text and TDLib status names occur in the wild. Never
        // echo descriptions or mistake unrelated formatting errors for a lost topic.
        let description = json["description"]
            .as_str()
            .unwrap_or_default()
            .to_ascii_lowercase()
            .replace('_', " ");
        let reason = description
            .trim()
            .trim_start_matches("bad request: ")
            .trim_end_matches('.');
        if matches!(
            reason.trim_start_matches("forum "),
            "message thread not found"
                | "message thread invalid"
                | "message thread id invalid"
                | "message thread closed"
                | "message thread is closed"
                | "topic not found"
                | "topic invalid"
                | "topic id invalid"
                | "topic closed"
                | "topic is closed"
                | "topic deleted"
        ) {
            failure.message = TOPIC_UNAVAILABLE.into();
        } else if matches!(reason, "message is not modified" | "message not modified")
            || reason.starts_with("message is not modified:")
        {
            failure.message = MESSAGE_UNCHANGED.into();
        } else if matches!(
            reason,
            "message to edit not found" | "message can't be edited"
        ) {
            failure.message = MESSAGE_UNAVAILABLE.into();
        }
    }
    failure
}

fn checked(response: Response) -> Result<Response, ApiError> {
    if response.status().is_success() {
        return Ok(response);
    }
    let code = response.status().as_u16();
    if matches!(code, 400 | 429) {
        let header = response
            .headers()
            .get(reqwest::header::RETRY_AFTER)
            .and_then(|v| v.to_str().ok()?.parse::<u32>().ok())
            .unwrap_or_default();
        let json = bounded(response, 64 * 1024)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        let mut failure = api_failure(code, &json);
        if code == 429 {
            failure.retry_after = failure.retry_after.max(u64::from(header));
        }
        return Err(failure);
    }
    Err(error(code))
}

fn decode(response: Response) -> Result<Value, ApiError> {
    let bytes = bounded(checked(response)?, 8 * MIB)?;
    let mut json: Value = serde_json::from_slice(&bytes).map_err(|_| error(0))?;
    if json["ok"] == true && !json["result"].is_null() {
        return Ok(json["result"].take());
    }
    let code = json["error_code"]
        .as_u64()
        .filter(|n| (400..600).contains(n))
        .unwrap_or(0);
    Err(api_failure(code as u16, &json))
}

impl Client {
    pub(super) fn new(token: &str) -> Result<Self, ApiError> {
        if !valid_token(token) {
            return Err(error(401));
        }
        Ok(Self {
            http: builder().https_only(true).build().map_err(|_| error(0))?,
            origin: "https://api.telegram.org".into(),
            token: token.into(),
        })
    }

    fn post(&self, method: &str) -> Result<RequestBuilder, ApiError> {
        if method.is_empty() || !method.bytes().all(|b| b.is_ascii_alphabetic()) {
            return Err(error(400));
        }
        Ok(self
            .http
            .post(format!("{}/bot{}/{method}", self.origin, self.token)))
    }
}

impl Bot for Client {
    fn call(&self, method: &str, data: Value) -> Result<Value, ApiError> {
        let mut request = self.post(method)?.json(&data);
        if method == "getUpdates" {
            let poll = data["timeout"].as_u64().unwrap_or_default().min(60);
            request = request.timeout(Duration::from_secs(poll + 10));
        } else if matches!(method, "getMe" | "getWebhookInfo" | "setMySettings") {
            // The desktop connect RPC includes four sequential requests.
            request = request.timeout(Duration::from_secs(10));
        }
        match decode(request.send().map_err(|_| error(0))?) {
            // A prior edit can succeed even if its HTTP response was lost.
            Err(e) if method == "editMessageText" && e.message == MESSAGE_UNCHANGED => {
                Ok(Value::Bool(true))
            }
            result => result,
        }
    }

    fn download(&self, path: &str) -> Result<Vec<u8>, ApiError> {
        if path.split('/').any(|p| matches!(p, "" | "." | ".."))
            || !path
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.' | b'/'))
        {
            return Err(error(400));
        }
        let url = format!("{}/file/bot{}/{path}", self.origin, self.token);
        let response = self
            .http
            .get(url)
            .timeout(FILE_TIMEOUT)
            .send()
            .map_err(|_| error(0))?;
        bounded(checked(response)?, 20 * MIB)
    }

    fn upload(
        &self,
        method: &str,
        data: Value,
        field: &str,
        name: &str,
        bytes: Vec<u8>,
    ) -> Result<Value, ApiError> {
        let limit = match (method, field) {
            ("sendPhoto", "photo") => 10 * MIB,
            ("sendDocument", "document") => 50 * MIB,
            _ => return Err(error(400)),
        };
        if bytes.len() > limit {
            return Err(error(413));
        }
        let mut form = multipart::Form::new();
        for (key, value) in data.as_object().ok_or_else(|| error(400))? {
            if key == field || !key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') {
                return Err(error(400));
            }
            if !value.is_null() {
                let text = value
                    .as_str()
                    .map(str::to_owned)
                    .unwrap_or_else(|| value.to_string());
                form = form.text(key.clone(), text);
            }
        }
        let filename = name
            .rsplit(['/', '\\'])
            .next()
            .filter(|s| !s.is_empty() && !s.contains([':', '"']) && !s.contains(char::is_control))
            .unwrap_or("result");
        let file = multipart::Part::bytes(bytes)
            .file_name(filename.to_owned())
            .mime_str("application/octet-stream")
            .map_err(|_| error(400))?;
        let response = self
            .post(method)?
            .timeout(FILE_TIMEOUT)
            .multipart(form.part(field.to_owned(), file))
            .send()
            .map_err(|_| error(0))?;
        decode(response)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::{io::Cursor, thread};
    use tiny_http::{Header, Response as Reply, Server};

    const TOKEN: &str = concat!("12345678:", "example_not_a_valid_bot_credential-");

    fn mock(reply: Reply<Cursor<Vec<u8>>>) -> (Client, thread::JoinHandle<(String, String)>) {
        let server = Server::http("127.0.0.1:0").unwrap();
        let client = Client {
            http: builder().no_proxy().build().unwrap(),
            origin: format!("http://{}", server.server_addr()),
            token: TOKEN.into(),
        };
        let task = thread::spawn(move || {
            let mut request = server
                .recv_timeout(Duration::from_secs(5))
                .unwrap()
                .unwrap();
            let url = request.url().to_owned();
            let mut body = String::new();
            request.as_reader().read_to_string(&mut body).unwrap();
            request.respond(reply).unwrap();
            (url, body)
        });
        (client, task)
    }

    #[test]
    fn credentials_and_paths_cannot_change_the_destination() {
        assert!(valid_token(TOKEN));
        for bad in [
            "",
            "1:abc",
            ":-",
            &format!("+{TOKEN}"),
            &format!("{TOKEN}/sendMessage"),
            &format!("{TOKEN}\n"),
        ] {
            assert!(!valid_token(bad));
        }
        let (client, task) = mock(Reply::from_data(b"image".to_vec()));
        for bad in [
            "../secret",
            "https://example.com/x",
            "a/b?key",
            "a/%2e%2e/b",
            "a\\b",
        ] {
            assert_eq!(client.download(bad).unwrap_err().code, 400);
        }
        assert_eq!(client.download("photos/file_0.jpg").unwrap(), b"image");
        assert_eq!(
            task.join().unwrap().0,
            format!("/file/bot{TOKEN}/photos/file_0.jpg")
        );
    }

    #[test]
    fn never_follows_redirects_or_echoes_server_text() {
        let redirect = Reply::from_string(TOKEN)
            .with_status_code(307)
            .with_header(Header::from_bytes("Location", "http://127.0.0.1:1/").unwrap());
        let (client, task) = mock(redirect);
        let err = client.call("getMe", json!({})).unwrap_err();
        assert_eq!(err.code, 307);
        assert!(!err.message.contains(TOKEN));
        task.join().unwrap();

        let body = json!({"ok":false,"description":TOKEN,"parameters":{"retry_after":7}});
        let (client, task) = mock(Reply::from_string(body.to_string()).with_status_code(429));
        let err = client
            .call("sendMessage", json!({"text":"hi"}))
            .unwrap_err();
        assert_eq!((err.code, err.retry_after), (429, 7));
        assert!(!err.message.contains(TOKEN));
        let (url, sent) = task.join().unwrap();
        assert_eq!(url, format!("/bot{TOKEN}/sendMessage"));
        assert_eq!(
            serde_json::from_str::<Value>(&sent).unwrap(),
            json!({"text":"hi"})
        );
    }

    #[test]
    fn chunked_downloads_are_bounded_without_a_content_length() {
        let (client, task) = mock(Reply::from_string("abcdef").with_chunked_threshold(1));
        let response = client.http.get(&client.origin).send().unwrap();
        assert_eq!(response.content_length(), None);
        assert_eq!(bounded(response, 5).unwrap_err().code, 413);
        task.join().unwrap();
    }

    #[test]
    fn errors_survive_proxies_without_trusting_the_response_body() {
        for (status, body, expected) in [
            (200, "not JSON", 0),
            (200, r#"{"ok":false,"error_code":401}"#, 401),
            (409, r#"{"ok":true,"result":true}"#, 409),
        ] {
            let (client, task) = mock(Reply::from_string(body).with_status_code(status));
            assert_eq!(client.call("getMe", json!({})).unwrap_err().code, expected);
            task.join().unwrap();
        }
        let rate_limit = Reply::from_string("busy")
            .with_status_code(429)
            .with_header(Header::from_bytes("Retry-After", "11").unwrap());
        let (client, task) = mock(rate_limit);
        assert_eq!(client.download("photos/0.jpg").unwrap_err().retry_after, 11);
        task.join().unwrap();
    }

    #[test]
    fn a_retried_edit_may_already_be_applied_or_have_lost_its_message() {
        for reason in [
            "Bad Request: message is not modified: same content",
            "MESSAGE_NOT_MODIFIED",
            "Bad Request: message to edit not found",
        ] {
            let body = json!({"ok":false,"error_code":400,"description":reason});
            let (client, task) = mock(Reply::from_string(body.to_string()).with_status_code(400));
            let response = client.call("editMessageText", json!({}));
            if reason.ends_with("not found") {
                assert!(response.unwrap_err().message_missing());
            } else {
                assert_eq!(response.unwrap(), json!(true));
            }
            task.join().unwrap();
        }
    }

    #[test]
    fn distinguishes_topic_loss_from_other_bad_requests() {
        for (status, reason, missing) in [
            (400, "Bad Request: message thread not found", true),
            (200, "Bad Request: TOPIC_CLOSED", true),
            (400, "MESSAGE_THREAD_INVALID", true),
            (200, "TOPIC_DELETED", true),
            (400, "Bad Request: message to reply not found", false),
            (
                200,
                "Bad Request: can't parse entities: TOPIC_CLOSED",
                false,
            ),
            (400, TOKEN, false),
        ] {
            let body = json!({"ok":false,"error_code":400,"description":reason});
            let (client, task) =
                mock(Reply::from_string(body.to_string()).with_status_code(status));
            let error = client.call("sendMessage", json!({})).unwrap_err();
            assert_eq!(error.code, 400);
            assert_eq!(error.topic_missing(), missing);
            assert!(!error.message.contains(reason));
            task.join().unwrap();
        }
    }

    #[test]
    fn setup_requires_message_callbacks_and_verified_topic_settings() {
        let ready = json!({"id":9,"username":"test_bot","has_topics_enabled":true,
            "allows_users_to_create_topics":false,"has_topic_sidebar":true});
        let wrong = json!({"id":9,"username":"test_bot","has_topics_enabled":true,
            "allows_users_to_create_topics":true,"has_topic_sidebar":false});
        let configure = |before: Value, status: u16, after: Option<Value>| {
            let server = Server::http("127.0.0.1:0").unwrap();
            let client = Client {
                http: builder().no_proxy().build().unwrap(),
                origin: format!("http://{}", server.server_addr()),
                token: TOKEN.into(),
            };
            let task = thread::spawn(move || {
                let respond = |method: &str, code: u16, body: Value| {
                    let mut request = server
                        .recv_timeout(Duration::from_secs(5))
                        .unwrap()
                        .unwrap();
                    assert_eq!(request.url(), format!("/bot{TOKEN}/{method}"));
                    if method == "setMySettings" {
                        let settings: Value = serde_json::from_reader(request.as_reader()).unwrap();
                        assert_eq!(
                            settings,
                            json!({
                                "has_topics_enabled":true,"allows_users_to_create_topics":false,
                                "has_topic_sidebar":true,"callback_query_mode":"default"
                            })
                        );
                    }
                    request
                        .respond(Reply::from_string(body.to_string()).with_status_code(code))
                        .unwrap();
                };
                respond("getMe", 200, json!({"ok":true,"result":before}));
                respond(
                    "getWebhookInfo",
                    200,
                    json!({"ok":true,"result":{"url":""}}),
                );
                if status == 429 {
                    respond(
                        "setMySettings",
                        429,
                        json!({"ok":false,"description":TOKEN}),
                    );
                    return;
                }
                respond(
                    "setMySettings",
                    200,
                    json!({"ok":true,"result":after.is_some()}),
                );
                if let Some(me) = after {
                    respond("getMe", 200, json!({"ok":true,"result":me}));
                }
            });
            let result = super::super::configure(&client);
            task.join().unwrap();
            result
        };
        let failure = configure(wrong.clone(), 429, None).unwrap_err();
        assert_eq!(failure, error(429).message);
        assert!(configure(ready.clone(), 200, None).is_err());
        assert!(configure(wrong.clone(), 200, Some(wrong)).is_err());
        let mut inline = ready.clone();
        inline["callback_query_mode"] = json!("inline");
        assert!(configure(ready.clone(), 200, Some(inline)).is_err());
        assert_eq!(
            configure(ready.clone(), 200, Some(ready)).unwrap(),
            (9, "test_bot".into())
        );
    }

    #[test]
    fn multipart_preserves_topic_and_omits_the_local_directory() {
        let (client, task) = mock(Reply::from_string(
            r#"{"ok":true,"result":{"message_id":9}}"#,
        ));
        let too_large = vec![0; 10 * MIB + 1];
        assert_eq!(
            client
                .upload("sendPhoto", json!({}), "photo", "x.jpg", too_large)
                .unwrap_err()
                .code,
            413
        );
        let data = json!({"chat_id":17,"message_thread_id":31,"caption":"结果"});
        let result = client
            .upload(
                "sendPhoto",
                data,
                "photo",
                r"C:\private\plot.png",
                b"test-image".to_vec(),
            )
            .unwrap();
        assert_eq!(result["message_id"], 9);
        let (url, sent) = task.join().unwrap();
        assert_eq!(url, format!("/bot{TOKEN}/sendPhoto"));
        assert!(!sent.contains("private"));
        for part in [
            "message_thread_id\"\r\n\r\n31",
            "photo\"; filename=\"plot.png\"",
            "结果",
            "test-image",
        ] {
            assert!(sent.contains(part));
        }
    }
}
