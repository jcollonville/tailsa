// Copyright (C) 2026 Jean Collonvillé
// SPDX-License-Identifier: AGPL-3.0-only

//! Language of the few texts the server writes itself: push notifications.
//! Everything else is worded by Tailsa. English is the default; French is the other.

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) enum Lang {
    #[default]
    En,
    Fr,
}

impl Lang {
    /// `en` or `fr` (a region such as `fr-CA` is accepted), case-insensitive.
    pub(crate) fn parse(code: &str) -> Option<Self> {
        let base = code.trim().split(['-', '_']).next()?.to_ascii_lowercase();
        match base.as_str() {
            "en" => Some(Self::En),
            "fr" => Some(Self::Fr),
            _ => None,
        }
    }

    /// The English or the French text.
    pub(crate) const fn pick<'a>(self, en: &'a str, fr: &'a str) -> &'a str {
        match self {
            Self::En => en,
            Self::Fr => fr,
        }
    }

    /// A percentage: `80%` in English, `80 %` (narrow no-break space) in French.
    pub(crate) fn percent(self, value: f64) -> String {
        match self {
            Self::En => format!("{value:.0}%"),
            Self::Fr => format!("{value:.0}\u{202f}%"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::Lang;

    #[test]
    fn codes_accept_a_region_and_any_case() {
        assert_eq!(Lang::parse("FR_ca"), Some(Lang::Fr));
        assert_eq!(Lang::parse("en-GB"), Some(Lang::En));
        assert_eq!(Lang::parse("es"), None);
    }

    #[test]
    fn percentages_follow_the_language() {
        assert_eq!(Lang::En.percent(80.0), "80%");
        assert_eq!(Lang::Fr.percent(80.0), "80\u{202f}%");
    }
}
