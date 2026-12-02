use super::*;

fn shows_initial(content: &AvatarContent) -> bool {
    matches!(content, AvatarContent::DisplayName(name) if name == "Ada Lovelace")
}

#[test]
fn no_photo_shows_the_initial() {
    let content = AvatarContent::photo_or_initial(None, "Ada Lovelace".to_owned());
    assert!(shows_initial(&content));
    assert_eq!(initial("Ada Lovelace"), "A");
}

#[test]
fn a_photo_that_cannot_be_drawn_shows_the_initial() {
    for photo in ["", "   ", "data:image/png,not-base64", "data:nothing"] {
        let content =
            AvatarContent::photo_or_initial(Some(photo.to_owned()), "Ada Lovelace".to_owned());
        assert!(shows_initial(&content), "{photo:?} should fall back");
    }
}

#[test]
fn a_drawable_photo_is_shown() {
    let photo = "data:image/png;base64,iVBORw0KGgo=".to_owned();
    let content = AvatarContent::photo_or_initial(Some(photo.clone()), "Ada".to_owned());
    assert!(matches!(content, AvatarContent::Image { url, .. } if url == photo));
}

#[test]
fn the_initial_is_one_capital_letter() {
    assert_eq!(initial("  ada"), "A");
    assert_eq!(initial("élodie"), "É");
    assert_eq!(initial("home.example.com"), "H");
    assert_eq!(initial(""), "");
    assert_eq!(initial("   "), "");
}
