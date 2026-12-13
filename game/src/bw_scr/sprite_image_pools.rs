//! Which pool a sprite or image record belongs to, by its address.
//!
//! A sprite's image list can link records from several pools: the simulation's image pool, the
//! client-only records past that pool's length, and the static pools the UI takes selection
//! circles, health bars and building placement overlays from. Only the first two are in a rollback
//! snapshot, and only the first is supposed to hold what the simulation's own sprites are made of,
//! so which pool an image is from says whether it belongs where it was found.

use std::fmt;
use std::mem::size_of;

use super::{BwScr, client_sprite_pool, scr};
use crate::bw;

/// The pool an image record is from.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) enum ImagePool {
    /// The pool the simulation's sprites take their images from.
    Simulation,
    /// The client-only records past the simulation pool's length.
    ClientOnly,
    SelectionCircle,
    HealthBar,
    /// The building ghost a placement shows over a unit the building could go on.
    PlacementGhost,
    /// The footprint shown with a placement ghost.
    PlacementFootprint,
    /// No known pool's record.
    #[default]
    Stray,
}

/// An image record's pool and its index there. A stray record has its address for an index.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct ImageSlot {
    pub pool: ImagePool,
    pub index: usize,
}

impl fmt::Display for ImageSlot {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let name = match self.pool {
            ImagePool::Simulation => "sim",
            ImagePool::ClientOnly => "client",
            ImagePool::SelectionCircle => "circle",
            ImagePool::HealthBar => "bar",
            ImagePool::PlacementGhost => "ghost",
            ImagePool::PlacementFootprint => "footprint",
            ImagePool::Stray => return write!(f, "stray:{:x}", self.index),
        };
        write!(f, "{name}:{}", self.index)
    }
}

/// A sprite record's place: in the simulation's pool, among the client-only records past its
/// length, or in neither, with its address for an index.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) enum SpriteSlot {
    Simulation(usize),
    ClientOnly(usize),
    Stray(usize),
    /// No sprite at all.
    #[default]
    None,
}

impl fmt::Display for SpriteSlot {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match *self {
            SpriteSlot::Simulation(index) => write!(f, "sim:{index}"),
            SpriteSlot::ClientOnly(index) => write!(f, "client:{index}"),
            SpriteSlot::Stray(address) => write!(f, "stray:{address:x}"),
            SpriteSlot::None => write!(f, "none"),
        }
    }
}

/// A run of equally sized records.
#[derive(Clone, Copy, Default)]
struct Records {
    start: usize,
    count: usize,
    record_size: usize,
}

impl Records {
    fn new<T>(start: *const T, count: usize) -> Records {
        Records {
            start: start as usize,
            count: if start.is_null() { 0 } else { count },
            record_size: size_of::<T>(),
        }
    }

    /// The index of the record at `address`, if it is the start of one of these.
    fn index_of(&self, address: usize) -> Option<usize> {
        let offset = address.wrapping_sub(self.start);
        (offset < self.count * self.record_size && offset.is_multiple_of(self.record_size))
            .then(|| offset / self.record_size)
    }
}

/// A pool vector's records: the ones in use as the simulation's pool, and the allocation's whole
/// capacity, which holds the client-only records too.
#[derive(Clone, Copy, Default)]
struct PoolVector {
    capacity: Records,
    length: usize,
}

impl PoolVector {
    unsafe fn read<T>(vector: Option<*mut scr::BwVector>) -> PoolVector {
        unsafe {
            match vector {
                Some(vector) if !vector.is_null() => PoolVector {
                    capacity: Records::new((*vector).data as *const T, (*vector).capacity),
                    length: (*vector).length,
                },
                _ => PoolVector::default(),
            }
        }
    }
}

/// Where every pool a sprite's images can come from is right now.
#[derive(Clone, Copy)]
pub(crate) struct SpriteImagePools {
    sprites: PoolVector,
    images: PoolVector,
    /// The static UI pools, each with the pool its records are from.
    ui: [(ImagePool, Records); 4],
}

impl SpriteImagePools {
    pub(crate) fn image_slot(&self, image: *const bw::Image) -> ImageSlot {
        let address = image as usize;
        if let Some(index) = self.images.capacity.index_of(address) {
            let pool = match index {
                _ if index < self.images.length => ImagePool::Simulation,
                _ if client_sprite_pool::is_private_image_index(index) => ImagePool::ClientOnly,
                _ => ImagePool::Stray,
            };
            let index = match pool {
                ImagePool::Stray => address,
                _ => index,
            };
            return ImageSlot { pool, index };
        }
        for (pool, records) in self.ui {
            if let Some(index) = records.index_of(address) {
                return ImageSlot { pool, index };
            }
        }
        ImageSlot {
            pool: ImagePool::Stray,
            index: address,
        }
    }

    pub(crate) fn sprite_slot(&self, sprite: *const bw::Sprite) -> SpriteSlot {
        let address = sprite as usize;
        if sprite.is_null() {
            return SpriteSlot::None;
        }
        match self.sprites.capacity.index_of(address) {
            Some(index) if index < self.sprites.length => SpriteSlot::Simulation(index),
            Some(index) if client_sprite_pool::is_private_sprite_index(index) => {
                SpriteSlot::ClientOnly(index)
            }
            _ => SpriteSlot::Stray(address),
        }
    }
}

impl BwScr {
    /// Where the sprite pool and every pool an image can come from are right now. Pools the
    /// analysis did not find are left empty, and their records count as strays.
    pub(crate) unsafe fn rollback_sprite_image_pools(&self) -> SpriteImagePools {
        unsafe {
            let (sprites, images) = self.client_sprite_pool.pool_vectors();
            let [circles, health_bars] = self.selection.visual_image_pools();
            let [ghosts, footprints] = match &self.placement_overlays {
                Some(pools) => pools.image_pools(),
                None => [(std::ptr::null_mut(), 0); 2],
            };
            let ui = |pool, (start, count): (*mut bw::Image, usize)| {
                (pool, Records::new(start as *const bw::Image, count))
            };
            SpriteImagePools {
                sprites: PoolVector::read::<scr::Sprite>(sprites),
                images: PoolVector::read::<bw::Image>(images),
                ui: [
                    ui(ImagePool::SelectionCircle, circles),
                    ui(ImagePool::HealthBar, health_bars),
                    ui(ImagePool::PlacementGhost, ghosts),
                    ui(ImagePool::PlacementFootprint, footprints),
                ],
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pools(
        sprites: &[scr::Sprite],
        images: &[bw::Image],
        circles: &[bw::Image],
    ) -> SpriteImagePools {
        SpriteImagePools {
            sprites: PoolVector {
                capacity: Records::new(sprites.as_ptr(), sprites.len()),
                length: 2,
            },
            images: PoolVector {
                capacity: Records::new(images.as_ptr(), images.len()),
                length: 2,
            },
            ui: [
                (
                    ImagePool::SelectionCircle,
                    Records::new(circles.as_ptr(), circles.len()),
                ),
                (ImagePool::HealthBar, Records::default()),
                (ImagePool::PlacementGhost, Records::default()),
                (ImagePool::PlacementFootprint, Records::default()),
            ],
        }
    }

    #[test]
    fn records_are_told_apart_by_address() {
        let sprites: Vec<scr::Sprite> = (0..3).map(|_| unsafe { std::mem::zeroed() }).collect();
        let images: Vec<bw::Image> = (0..3).map(|_| unsafe { std::mem::zeroed() }).collect();
        let circles: Vec<bw::Image> = (0..2).map(|_| unsafe { std::mem::zeroed() }).collect();
        let pools = pools(&sprites, &images, &circles);

        let slot = pools.image_slot(&images[1]);
        assert_eq!((slot.pool, slot.index), (ImagePool::Simulation, 1));
        assert_eq!(slot.to_string(), "sim:1");
        // Past the pool's length and short of the client-only records.
        assert_eq!(pools.image_slot(&images[2]).pool, ImagePool::Stray);
        let slot = pools.image_slot(&circles[1]);
        assert_eq!((slot.pool, slot.index), (ImagePool::SelectionCircle, 1));
        assert_eq!(slot.to_string(), "circle:1");
        // Not the start of a record.
        let inside = (&raw const images[0]).cast::<u8>().wrapping_add(1);
        assert_eq!(pools.image_slot(inside.cast()).pool, ImagePool::Stray);

        let sprite = sprites.as_ptr() as *const bw::Sprite;
        assert_eq!(pools.sprite_slot(sprite), SpriteSlot::Simulation(0));
        assert_eq!(pools.sprite_slot(std::ptr::null()), SpriteSlot::None);
        assert_eq!(pools.sprite_slot(std::ptr::null()).to_string(), "none");
        let past = (&raw const sprites[2]) as *const bw::Sprite;
        assert_eq!(pools.sprite_slot(past), SpriteSlot::Stray(past as usize));
    }
}
