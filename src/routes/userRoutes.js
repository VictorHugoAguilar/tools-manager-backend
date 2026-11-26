const express = require("express");
const { userController } = require("../controllers/userController");
const {
    requireAuthenticated,
    requireCsrf,
    requirePermission
} = require("../middleware/authMiddleware");
const { uploadUserAvatar } = require("../middleware/userAvatarUploadMiddleware");

const userRouter = express.Router();
userRouter.use(requireAuthenticated);

userRouter.get("/me", userController.getMe);
userRouter.patch("/me", requireCsrf, userController.updateMe);
userRouter.get("/me/navigation", userController.getNavigation);
userRouter.patch("/me/navigation/:id", requireCsrf, userController.updateNavigation);
userRouter.delete("/me/navigation", requireCsrf, userController.resetNavigation);
userRouter.patch("/me/password", requireCsrf, userController.changeMyPassword);
userRouter.post("/me/avatar", requireCsrf, uploadUserAvatar, userController.uploadMyAvatar);

module.exports = { userRouter };
