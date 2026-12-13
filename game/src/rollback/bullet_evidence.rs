//! What a client keeps of its bullets at a report position, beyond what the state hash covers: each
//! bullet's sprite and every image linked onto it.
//!
//! A bullet whose own images have all ended stays in the simulation for as long as its sprite
//! still has any image linked, so a bullet that one client holds longer than the others shows the
//! reason in its sprite: an image that is not the sprite's own, an image record from a pool the
//! simulation does not allocate from, or a script that is behind where it should be. None of that
//! is in the hash, which only says that a bullet too many was there.

use std::fmt::Write as _;

use crate::bw;
use crate::bw_scr::BwScr;
use crate::bw_scr::sprite_image_pools::{ImageSlot, SpriteImagePools, SpriteSlot};
use crate::rollback::state_hash::{BulletRecord, MAX_LIST_ENTRIES};

/// How many of a sprite's images are kept, from the front of its list. A sprite with more still
/// has all of them counted.
const IMAGES_KEPT: usize = 4;

/// Upper bound on the images counted for one sprite, against a list whose links have been
/// overwritten.
const MAX_IMAGES_WALKED: usize = 64;

/// One image linked onto a bullet's sprite.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct ImageEvidence {
    pub slot: ImageSlot,
    pub image_id: u16,
    pub drawfunc: u8,
    pub flags: u16,
    pub iscript_header: u16,
    pub iscript_animation: u8,
    pub iscript_pos: u16,
    pub iscript_wait: u8,
    /// The sprite the image names as its parent, when that is not the sprite it is linked onto.
    pub foreign_parent: Option<SpriteSlot>,
}

/// A bullet's sprite and the images linked onto it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct SpriteEvidence {
    pub slot: SpriteSlot,
    pub sprite_id: u16,
    pub flags: u8,
    pub visibility_mask: u8,
    pub selection_flash_timer: u8,
    /// How many images the sprite's list holds, up to [`MAX_IMAGES_WALKED`].
    pub image_count: u8,
    /// The first [`IMAGES_KEPT`] of them, in list order.
    pub images: [ImageEvidence; IMAGES_KEPT],
}

impl SpriteEvidence {
    fn kept_images(&self) -> &[ImageEvidence] {
        &self.images[..usize::from(self.image_count).min(IMAGES_KEPT)]
    }
}

/// A bullet of the active list: what the state hash covers of it, where it is in memory, and its
/// sprite.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct BulletEvidence {
    pub address: usize,
    pub record: BulletRecord,
    pub order_state: u8,
    pub order_signal: u8,
    pub sprite: SpriteEvidence,
}

/// Appends every bullet of the active list to `out`, in the order the state hash covers them.
pub(crate) unsafe fn collect(bw: &BwScr, out: &mut Vec<BulletEvidence>) {
    unsafe {
        let pools = bw.rollback_sprite_image_pools();
        let mut bullet = bw.rollback_list_head("first_active_bullet") as *const bw::Bullet;
        let mut walked = 0;
        while !bullet.is_null() && walked < MAX_LIST_ENTRIES {
            let b = &*bullet;
            out.push(BulletEvidence {
                address: bullet as usize,
                record: BulletRecord::read(b),
                order_state: b.order_state,
                order_signal: b.order_signal,
                sprite: read_sprite(&pools, b.flingy.sprite),
            });
            bullet = b.flingy.next as *const bw::Bullet;
            walked += 1;
        }
    }
}

/// Reads `sprite` and the images its list links, following only the links the game itself follows
/// when it steps the sprite. An image's parent is compared and placed by address, never read.
unsafe fn read_sprite(pools: &SpriteImagePools, sprite: *const bw::Sprite) -> SpriteEvidence {
    unsafe {
        let mut evidence = SpriteEvidence {
            slot: pools.sprite_slot(sprite),
            ..SpriteEvidence::default()
        };
        if sprite.is_null() {
            return evidence;
        }
        evidence.sprite_id = (*sprite).sprite_id;
        evidence.flags = (*sprite).flags;
        evidence.visibility_mask = (*sprite).visibility_mask;
        evidence.selection_flash_timer = (*sprite).selection_flash_timer;
        let mut image = (*sprite).version_specific.scr.first_image as *const bw::Image;
        let mut count = 0;
        while !image.is_null() && count < MAX_IMAGES_WALKED {
            if count < IMAGES_KEPT {
                let parent = (*image).parent as *const bw::Sprite;
                evidence.images[count] = ImageEvidence {
                    slot: pools.image_slot(image),
                    image_id: (*image).image_id,
                    drawfunc: (*image).drawfunc,
                    flags: (*image).flags,
                    iscript_header: (*image).iscript.header,
                    iscript_animation: (*image).iscript.animation,
                    iscript_pos: (*image).iscript.pos,
                    iscript_wait: (*image).iscript.wait,
                    foreign_parent: (parent != sprite).then(|| pools.sprite_slot(parent)),
                };
            }
            image = (*image).next;
            count += 1;
        }
        evidence.image_count = count as u8;
        evidence
    }
}

/// The columns of a bullet table. `images` holds one entry per image, separated by spaces, each
/// `slot/image_id/drawfunc/flags/iscript_header/iscript_animation/iscript_pos/iscript_wait/parent`
/// where `slot` and `parent` are a pool name and an index in it (`parent` is `own` for the sprite
/// the image is linked onto).
pub(crate) const TABLE_COLUMNS: &str = "position,frame,index,address,weapon_id,player,state,\
    order_state,order_signal,order_timer,death_timer,flags,bounces_remaining,parent,hitpoints,\
    exact_x,exact_y,current_speed,facing_direction,movement_direction,move_target_x,\
    move_target_y,move_target_unit,target_x,target_y,target_unit,bullet_hash,sprite,sprite_id,\
    sprite_flags,sprite_visibility_mask,sprite_flash_timer,image_count,images";

/// Appends a row per bullet of one position to `text`, in list order.
pub(crate) fn write_rows(text: &mut String, position: u32, frame: u32, bullets: &[BulletEvidence]) {
    for (index, bullet) in bullets.iter().enumerate() {
        let record = &bullet.record;
        let flingy = &record.flingy;
        let sprite = &bullet.sprite;
        let _ = write!(
            text,
            "{position},{frame},{index},{:x},{},{},{},{},{},{},{},{:x},{},{:x},{},{},{},{},{},{},\
             {},{},{:x},{},{},{:x},{:016x},{},{},{:x},{:x},{},{},",
            bullet.address,
            record.weapon_id,
            record.player,
            record.state,
            bullet.order_state,
            bullet.order_signal,
            record.order_timer,
            record.death_timer,
            record.flags,
            record.bounces_remaining,
            record.parent,
            flingy.hitpoints,
            flingy.exact_x,
            flingy.exact_y,
            flingy.current_speed,
            flingy.facing_direction,
            flingy.movement_direction,
            flingy.move_target.x,
            flingy.move_target.y,
            flingy.move_target.unit,
            record.target.x,
            record.target.y,
            record.target.unit,
            record.hash(),
            sprite.slot,
            sprite.sprite_id,
            sprite.flags,
            sprite.visibility_mask,
            sprite.selection_flash_timer,
            sprite.image_count,
        );
        for (i, image) in sprite.kept_images().iter().enumerate() {
            if i != 0 {
                text.push(' ');
            }
            let _ = write!(
                text,
                "{}/{}/{}/{:x}/{}/{}/{:x}/{}/",
                image.slot,
                image.image_id,
                image.drawfunc,
                image.flags,
                image.iscript_header,
                image.iscript_animation,
                image.iscript_pos,
                image.iscript_wait,
            );
            match image.foreign_parent {
                Some(parent) => {
                    let _ = write!(text, "{parent}");
                }
                None => text.push_str("own"),
            }
        }
        text.push('\n');
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::bw_scr::sprite_image_pools::ImagePool;

    #[test]
    fn a_row_has_every_column_and_lists_each_kept_image() {
        let own = ImageEvidence {
            slot: ImageSlot {
                pool: ImagePool::Simulation,
                index: 812,
            },
            image_id: 520,
            drawfunc: 0,
            flags: 0x11,
            iscript_header: 334,
            iscript_animation: 1,
            iscript_pos: 0x57be,
            iscript_wait: 0,
            foreign_parent: None,
        };
        let circle = ImageEvidence {
            slot: ImageSlot {
                pool: ImagePool::SelectionCircle,
                index: 3,
            },
            image_id: 0x231,
            foreign_parent: Some(SpriteSlot::Simulation(40)),
            ..ImageEvidence::default()
        };
        let mut sprite = SpriteEvidence {
            slot: SpriteSlot::Simulation(77),
            sprite_id: 334,
            visibility_mask: 0x1c,
            // More images than are kept: only the kept ones are listed.
            image_count: 9,
            ..SpriteEvidence::default()
        };
        sprite.images[0] = own;
        sprite.images[1] = circle;
        let bullet = BulletEvidence {
            address: 0xabc0,
            sprite,
            ..BulletEvidence::default()
        };
        let mut text = String::new();
        write_rows(&mut text, 16, 15, &[bullet, BulletEvidence::default()]);
        let rows = text.lines().collect::<Vec<_>>();
        assert_eq!(rows.len(), 2);
        let columns = TABLE_COLUMNS.split(',').count();
        for row in &rows {
            assert_eq!(row.split(',').count(), columns, "{row}");
        }
        let cells = rows[0].split(',').collect::<Vec<_>>();
        assert_eq!(&cells[..4], ["16", "15", "0", "abc0"]);
        assert_eq!(cells[columns - 7], "sim:77");
        assert_eq!(cells[columns - 2], "9");
        let images = cells[columns - 1].split(' ').collect::<Vec<_>>();
        assert_eq!(images.len(), IMAGES_KEPT);
        assert_eq!(images[0], "sim:812/520/0/11/334/1/57be/0/own");
        assert_eq!(images[1], "circle:3/561/0/0/0/0/0/0/sim:40");
        // A bullet with no sprite has no images to list.
        let cells = rows[1].split(',').collect::<Vec<_>>();
        assert_eq!(cells[columns - 7], "none");
        assert_eq!(cells[columns - 1], "");
    }
}
