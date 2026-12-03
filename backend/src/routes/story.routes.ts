import { Router } from 'express';
import { AccessRole } from '@prisma/client';
import { authenticate, requirePatientAccess } from '../middleware/auth.js';
import { validateUuidParams } from '../validators/common.validator.js';
import { storyService } from '../services/story.service.js';
import { sendError, sendSuccess } from '../utils/response.js';

const router = Router();

// Story ids look like "album.<uuid>.<part>" or "storybook.<uuid>.<part>".
const STORY_ID = /^(album|storybook)\.[0-9a-f-]{36}\.[0-9]{1,3}$/i;

// GET /patients/:patientId/stories — paged storybooks (verified memories only)
router.get(
  '/patients/:patientId/stories',
  authenticate,
  validateUuidParams('patientId'),
  requirePatientAccess(AccessRole.VIEWER, undefined, { allowPatient: true }),
  async (req, res, next) => {
    try {
      sendSuccess(res, await storyService.listStorySummaries(req.params.patientId as string));
    } catch (err) {
      next(err);
    }
  }
);

// GET /patients/:patientId/stories/:storyId — one story with all its pages
router.get(
  '/patients/:patientId/stories/:storyId',
  authenticate,
  validateUuidParams('patientId'),
  requirePatientAccess(AccessRole.VIEWER, undefined, { allowPatient: true }),
  async (req, res, next) => {
    try {
      const storyId = req.params.storyId as string;
      if (!STORY_ID.test(storyId)) {
        sendError(res, 'VALIDATION_ERROR', 'Invalid story id', 400);
        return;
      }
      sendSuccess(res, await storyService.getStory(req.params.patientId as string, storyId));
    } catch (err) {
      next(err);
    }
  }
);

export default router;
