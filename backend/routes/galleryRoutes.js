// Router album: public xem album, admin quản lý gallery.
const express = require("express");
const router = express.Router();
const galleryController = require("../controllers/galleryController");
const { verifyAdmin } = require("../middleware/authMiddleware");

// ==========================================
// ADMIN ROUTES
// ==========================================
router.get("/admin/all", verifyAdmin, galleryController.getAllGalleriesAdmin);

router.get("/admin/:id", verifyAdmin, galleryController.getGalleryByIdAdmin);

router.post("/admin", verifyAdmin, galleryController.createGallery);

router.put("/admin/reorder", verifyAdmin, galleryController.reorderGalleries);

router.put("/admin/:id", verifyAdmin, galleryController.updateGallery);

router.patch(
  "/admin/:id/toggle-active",
  verifyAdmin,
  galleryController.toggleGalleryActive,
);

router.delete("/admin/:id", verifyAdmin, galleryController.deleteGallery);

// Admin làm mới cache ảnh Drive
router.post("/admin/:id/refresh-images", verifyAdmin, galleryController.refreshGalleryImages);

// ==========================================
// PUBLIC ROUTES
// ==========================================
router.get("/", galleryController.getAllGalleries);

router.get("/:id/share", galleryController.renderGallerySharePage);

router.get("/:id", galleryController.getGalleryById);

module.exports = router;
