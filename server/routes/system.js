import express from 'express';
import { getSystemStorageStatus } from '../services/dbService.js';
import { PythonPaddleOcrAdapter } from '../services/ocrAdapter.js';
import { getGroqStatus } from '../services/groqClient.js';

const router = express.Router();

router.get('/status', async (req, res) => {
  const dbStatus = getSystemStorageStatus();
  const paddleAdapter = new PythonPaddleOcrAdapter();
  const visionHealth = await paddleAdapter.checkHealth(1500);
  const groqStatus = getGroqStatus();
  const hasGoogleVision = Boolean(process.env.GOOGLE_VISION_API_KEY && process.env.GOOGLE_VISION_API_KEY.trim());

  let ocrDescription = 'Local PaddleOCR service offline (start intelligence service or run explicit Demo Mode)';
  let activeProvider = 'paddleocr_offline';
  if (visionHealth.healthy) {
    activeProvider = 'paddleocr';
    ocrDescription = `Local Python PaddleOCR Service (${visionHealth.provider_version || 'CPU'})`;
  } else if (hasGoogleVision) {
    activeProvider = 'google_cloud_vision';
    ocrDescription = 'Google Cloud Vision API Fallback Ready (Local PaddleOCR offline)';
  }

  res.json({
    success: true,
    data: {
      appName: 'BUSTD',
      tagline: 'Spot the red flags.',
      version: '1.0.0-m1',
      environment: process.env.NODE_ENV || 'development',
      storage: {
        mode: dbStatus.storageMode, // 'mongodb' or 'local_file_store'
        isMongoConnected: dbStatus.isMongoConnected,
        description: dbStatus.isMongoConnected
          ? 'MongoDB Atlas Active (Mongoose connected)'
          : 'Local File Store Fallback Active (Zero configuration, persisting to server/data/store.json)'
      },
      ocr: {
        provider: activeProvider,
        version: visionHealth.provider_version || '1.0.0',
        isHosted: !visionHealth.healthy && hasGoogleVision,
        visionServiceHealthy: Boolean(visionHealth.healthy),
        visionServiceUrl: paddleAdapter.baseUrl,
        googleVisionConfigured: hasGoogleVision,
        description: ocrDescription
      },
      llm: groqStatus,
      demoUser: {
        name: 'Senior Packaging QA Inspector',
        role: 'Lead Metrology Reviewer',
        organization: 'Enterprise Pre-Press Quality Assurance'
      }
    }
  });
});

export default router;
