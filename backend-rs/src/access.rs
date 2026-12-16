use std::collections::HashSet;

pub const ALL_WORKSPACE_SECTIONS: &[&str] = &[
    "chat",
    "workflows",
    "datasources",
    "models",
    "knowledge",
    "tools",
    "extensions",
    "governance",
    "observability",
    "connections",
    "tokens",
    "deployment",
];

pub const CONFIGURABLE_NON_ADMIN_MENUS: &[&str] = &[
    "chat",
    "workflows",
    "models",
    "extensions",
    "governance",
    "tokens",
    "datasources",
    "knowledge",
    "tools",
];

pub const DEFAULT_NON_ADMIN_MENUS: &[&str] = &[
    "chat",
    "workflows",
    "models",
    "extensions",
    "governance",
    "tokens",
];

pub fn sanitize_non_admin_menus(input: &[String]) -> Vec<String> {
    let allowed: HashSet<&str> = input.iter().map(|s| s.as_str()).collect();
    CONFIGURABLE_NON_ADMIN_MENUS
        .iter()
        .filter(|id| allowed.contains(**id))
        .map(|id| (*id).to_string())
        .collect()
}

pub fn resolve_effective_menus(
    role: &str,
    custom_allowed: Option<&[String]>,
    workspace_default: Option<&[String]>,
) -> Vec<String> {
    if role == "admin" {
        return ALL_WORKSPACE_SECTIONS.iter().map(|s| (*s).to_string()).collect();
    }
    if let Some(custom) = custom_allowed {
        return sanitize_non_admin_menus(custom);
    }
    if let Some(defaults) = workspace_default {
        return sanitize_non_admin_menus(defaults);
    }
    DEFAULT_NON_ADMIN_MENUS.iter().map(|s| (*s).to_string()).collect()
}

pub fn has_menu_access(role: &str, allowed_menus: &[String], menu_id: &str) -> bool {
    if role == "admin" {
        return true;
    }
    allowed_menus.iter().any(|m| m == menu_id)
}

/// Strict per-user automation ownership rule:
/// Only the user who created the automation can view, edit, execute, or delete it.
pub fn can_owner_access_workflow(user_id: &str, workflow_owner_id: &str) -> bool {
    !user_id.is_empty() && user_id == workflow_owner_id
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn non_admin_default_menus_match_six_defaults() {
        let resolved = resolve_effective_menus("user", None, None);
        assert_eq!(
            resolved,
            vec!["chat", "workflows", "models", "extensions", "governance", "tokens"]
        );
    }

    #[test]
    fn sanitize_strips_admin_only_sections() {
        let cleaned = sanitize_non_admin_menus(&[
            "connections".into(),
            "deployment".into(),
            "chat".into(),
            "workflows".into(),
        ]);
        assert_eq!(cleaned, vec!["chat", "workflows"]);
    }

    #[test]
    fn strict_per_user_workflow_isolation() {
        assert!(can_owner_access_workflow("user-a", "user-a"));
        assert!(!can_owner_access_workflow("admin-1", "user-a"));
        assert!(!can_owner_access_workflow("user-b", "user-a"));
    }
}
