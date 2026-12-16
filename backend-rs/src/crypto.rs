use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use chrono::Utc;
use hmac::{Hmac, Mac};
use rand::RngCore;
use scrypt::{scrypt, Params};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;

type HmacSha256 = Hmac<Sha256>;

const SCRYPT_KEYLEN: usize = 64;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionPayload {
    pub sub: String,
    pub email: String,
    pub role: String,
    pub iat: i64,
    pub exp: i64,
}

/// Compatible with Node.js `crypto.scryptSync(password, salt, 64)` (N=16384, r=8, p=1).
pub fn hash_password(password: &str) -> Result<String, String> {
    let mut salt_bytes = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut salt_bytes);
    let salt_hex = hex::encode(salt_bytes);
    let params = Params::new(14, 8, 1, SCRYPT_KEYLEN).map_err(|e| e.to_string())?;
    let mut derived = [0u8; SCRYPT_KEYLEN];
    scrypt(password.as_bytes(), salt_hex.as_bytes(), &params, &mut derived)
        .map_err(|e| e.to_string())?;
    Ok(format!("{}:{}", salt_hex, hex::encode(derived)))
}

pub fn verify_password(password: &str, stored_hash: &str) -> bool {
    let mut parts = stored_hash.split(':');
    let Some(salt) = parts.next() else {
        return false;
    };
    let Some(key_hex) = parts.next() else {
        return false;
    };
    if parts.next().is_some() || salt.is_empty() || key_hex.is_empty() {
        return false;
    }
    let Ok(stored_bytes) = hex::decode(key_hex) else {
        return false;
    };
    if stored_bytes.len() != SCRYPT_KEYLEN {
        return false;
    }
    let Ok(params) = Params::new(14, 8, 1, SCRYPT_KEYLEN) else {
        return false;
    };
    let mut derived = [0u8; SCRYPT_KEYLEN];
    if scrypt(password.as_bytes(), salt.as_bytes(), &params, &mut derived).is_err() {
        return false;
    }
    derived.ct_eq(&stored_bytes).into()
}

pub fn sign_session_token(
    sub: &str,
    email: &str,
    role: &str,
    secret: &str,
    ttl_seconds: i64,
) -> Result<String, String> {
    let now = Utc::now().timestamp();
    let payload = SessionPayload {
        sub: sub.to_string(),
        email: email.to_string(),
        role: role.to_string(),
        iat: now,
        exp: now + ttl_seconds,
    };
    let header_b64 = URL_SAFE_NO_PAD.encode(r#"{"alg":"HS256","typ":"JWT"}"#);
    let body_json = serde_json::to_string(&payload).map_err(|e| e.to_string())?;
    let body_b64 = URL_SAFE_NO_PAD.encode(body_json.as_bytes());
    let signing_input = format!("{}.{}", header_b64, body_b64);

    let mut mac = HmacSha256::new_from_slice(secret.as_bytes()).map_err(|e| e.to_string())?;
    mac.update(signing_input.as_bytes());
    let sig_b64 = URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes());
    Ok(format!("{}.{}", signing_input, sig_b64))
}

pub fn verify_session_token(token: &str, secret: &str) -> Option<SessionPayload> {
    let parts: Vec<&str> = token.split('.').collect();
    if parts.len() != 3 {
        return None;
    }
    let signing_input = format!("{}.{}", parts[0], parts[1]);
    let mut mac = HmacSha256::new_from_slice(secret.as_bytes()).ok()?;
    mac.update(signing_input.as_bytes());
    let expected_sig = URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes());

    if parts[2].len() != expected_sig.len()
        || !bool::from(parts[2].as_bytes().ct_eq(expected_sig.as_bytes()))
    {
        return None;
    }

    let decoded = URL_SAFE_NO_PAD.decode(parts[1]).ok()?;
    let payload: SessionPayload = serde_json::from_slice(&decoded).ok()?;
    if payload.sub.is_empty() || payload.exp < Utc::now().timestamp() {
        return None;
    }
    Some(payload)
}

pub fn generate_personal_access_token() -> (String, String, String) {
    let mut bytes = [0u8; 24];
    rand::thread_rng().fill_bytes(&mut bytes);
    let plaintext = format!("odk_{}", URL_SAFE_NO_PAD.encode(bytes));
    let prefix = plaintext.chars().take(12).collect::<String>();
    let token_hash = hash_personal_access_token(&plaintext);
    (plaintext, prefix, token_hash)
}

pub fn hash_personal_access_token(plaintext: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(plaintext.as_bytes());
    hex::encode(hasher.finalize())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scrypt_roundtrip_works() {
        let hash = hash_password("SuperSecret123!").unwrap();
        assert!(verify_password("SuperSecret123!", &hash));
        assert!(!verify_password("WrongPass", &hash));
    }

    #[test]
    fn jwt_roundtrip_and_tamper_rejected() {
        let tok = sign_session_token("u1", "a@b.com", "admin", "secret-key", 3600).unwrap();
        let parsed = verify_session_token(&tok, "secret-key").unwrap();
        assert_eq!(parsed.sub, "u1");
        assert_eq!(parsed.role, "admin");
        assert!(verify_session_token(&tok, "wrong-secret").is_none());
    }

    #[test]
    fn pat_format_and_hash() {
        let (plain, prefix, hash) = generate_personal_access_token();
        assert!(plain.starts_with("odk_"));
        assert_eq!(prefix.len(), 12);
        assert_eq!(hash, hash_personal_access_token(&plain));
    }
}
