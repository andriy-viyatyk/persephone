//! The marked area of the snip overlay, as pure arithmetic.

#[derive(Debug, PartialEq)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

/// The marked area inside one monitor, in its client pixels. The far edge is exclusive.
pub fn selection_rect(start: (i32, i32), end: (i32, i32), size: (i32, i32)) -> Rect {
    let left = start.0.min(end.0).clamp(0, size.0);
    let top = start.1.min(end.1).clamp(0, size.1);
    let right = start.0.max(end.0).clamp(0, size.0);
    let bottom = start.1.max(end.1).clamp(0, size.1);
    Rect {
        x: left,
        y: top,
        w: right - left,
        h: bottom - top,
    }
}

/// Large enough to become a picture.
pub fn completes(r: &Rect) -> bool {
    r.w > 5 && r.h > 5
}

/// Large enough to highlight.
pub fn highlights(r: &Rect) -> bool {
    r.w > 2 && r.h > 2
}

#[cfg(test)]
mod tests {
    use super::*;

    const SIZE: (i32, i32) = (800, 600);

    fn rect(x: i32, y: i32, w: i32, h: i32) -> Rect {
        Rect { x, y, w, h }
    }

    #[test]
    fn four_drag_directions_give_the_same_area() {
        let expected = rect(10, 20, 30, 40);
        for (start, end) in [
            ((10, 20), (40, 60)),
            ((40, 60), (10, 20)),
            ((10, 60), (40, 20)),
            ((40, 20), (10, 60)),
        ] {
            assert_eq!(selection_rect(start, end, SIZE), expected);
        }
    }

    #[test]
    fn past_the_left_edge_stops_at_it() {
        assert_eq!(
            selection_rect((100, 100), (-50, 120), SIZE),
            rect(0, 100, 100, 20)
        );
    }

    #[test]
    fn past_the_top_edge_stops_at_it() {
        assert_eq!(
            selection_rect((100, 100), (120, -50), SIZE),
            rect(100, 0, 20, 100)
        );
    }

    #[test]
    fn past_the_right_and_bottom_edges_stops_at_the_size() {
        assert_eq!(
            selection_rect((700, 500), (900, 700), SIZE),
            rect(700, 500, 100, 100)
        );
        assert_eq!(selection_rect((700, 500), (799, 599), SIZE).w, 99);
    }

    #[test]
    fn start_outside_and_end_inside() {
        assert_eq!(
            selection_rect((-30, -40), (50, 60), SIZE),
            rect(0, 0, 50, 60)
        );
    }

    #[test]
    fn both_outside_on_one_side_give_no_width() {
        assert_eq!(selection_rect((-90, 10), (-10, 50), SIZE).w, 0);
    }

    #[test]
    fn size_limits() {
        assert!(!highlights(&rect(0, 0, 1, 1)));
        assert!(!highlights(&rect(0, 0, 2, 2)));
        assert!(highlights(&rect(0, 0, 3, 3)));
        assert!(!completes(&rect(0, 0, 5, 5)));
        assert!(completes(&rect(0, 0, 6, 6)));
    }
}
