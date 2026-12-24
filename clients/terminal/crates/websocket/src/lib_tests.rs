use tungstenite::protocol::CloseFrame;

use super::*;

#[test]
fn reads_the_code_of_a_close_frame() {
    let close = Message(tungstenite::Message::Close(Some(CloseFrame {
        code: 4006.into(),
        reason: "not allowed".into(),
    })));
    assert_eq!(close.close_code(), Some(4006));
}

#[test]
fn has_no_code_for_anything_else() {
    assert_eq!(
        Message(tungstenite::Message::Close(None)).close_code(),
        None
    );
    assert_eq!(Message::new_text("4006".into()).close_code(), None);
}
