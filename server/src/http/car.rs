// Copyright (C) 2026 Jean Collonvillé
// SPDX-License-Identifier: AGPL-3.0-only

//! Model, paint and the official render for a vehicle card.
//!
//! The card shows the official Tesla render when one exists. Otherwise
//! `car.png` serves the embedded generic silhouette PNG.

use super::render::Spec;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum Body {
    Model3,
    ModelY,
    ModelS,
    ModelX,
    Cybertruck,
}

#[derive(Clone, Debug)]
pub(crate) struct Look {
    pub body: Body,
    /// Known model name, `None` when the archive does not say.
    pub model: Option<&'static str>,
    /// Official render to try first, `None` when the car has none.
    pub render: Option<Spec>,
}

impl Default for Look {
    fn default() -> Self {
        Self::from(None, None)
    }
}

impl Look {
    pub(crate) fn from(model: Option<&str>, _color: Option<&str>) -> Self {
        let model_key = model
            .unwrap_or("")
            .to_ascii_lowercase()
            .replace(['_', ' ', '-'], "");
        let model_key = model_key.trim_start_matches("tesla");
        let (body, name) = match model_key.trim_start_matches("model") {
            "3" => (Body::Model3, Some("Model 3")),
            "y" => (Body::ModelY, Some("Model Y")),
            "s" => (Body::ModelS, Some("Model S")),
            "x" => (Body::ModelX, Some("Model X")),
            "cybertruck" | "ct" => (Body::Cybertruck, Some("Cybertruck")),
            _ => (Body::Model3, None),
        };
        Self {
            body,
            model: name,
            render: None,
        }
    }

    /// Adds the official render for a stored wheel name, when one exists.
    pub(crate) fn with_render(mut self, color: Option<&str>, wheel: Option<&str>) -> Self {
        self.render = Spec::from_vehicle(self.body, color, wheel);
        self
    }

    /// Applies the wheel picked in Settings to the render, when this body offers it.
    pub(crate) fn with_wheel_choice(mut self, code: Option<&str>) -> Self {
        self.render = self.render.map(|spec| spec.with_choice(code));
        self
    }
}

#[cfg(test)]
mod tests {
    use super::{Body, Look};

    #[test]
    fn models_map_from_fleet_and_teslamate_names() {
        let look = Look::from(Some("modely"), Some("PearlWhite"));
        assert_eq!(look.body, Body::ModelY);
        assert_eq!(look.model, Some("Model Y"));
        assert_eq!(Look::from(Some("Model S"), None).body, Body::ModelS);
        assert_eq!(Look::from(Some("cybertruck"), None).body, Body::Cybertruck);
        assert_eq!(Look::from(None, Some("Chartreuse")).model, None);
    }
}
