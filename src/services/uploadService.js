const crypto = require('crypto');
const path = require('path');
const sharp = require('sharp');
const { getBucket } = require('../firebase');

const ALLOWED_MIME_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
const MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024; // 5MB
const UPLOAD_PREFIX = 'uploads/';
// Largest width an uploaded image is stored at. The blog's content column is
// ~768px wide, so 1600px still covers 2x screens with room to spare.
const MAX_IMAGE_WIDTH = 1600;
const WEBP_QUALITY = 80;
// Upload filenames are unique (timestamp + random hex) and never overwritten,
// so browsers and the CDN can keep them for a year without revalidating.
const CACHE_CONTROL = 'public, max-age=31536000, immutable';

function isAllowedMimeType(mimetype) {
  return ALLOWED_MIME_TYPES.includes(mimetype);
}

// A name is only ever "our" upload if it's exactly what uploadImage()
// generates — no slashes, no "..", nothing that could escape the uploads/
// prefix when building a storage path out of user input.
function isValidImageName(name) {
  return Boolean(name) && !name.includes('/') && !name.includes('..');
}

function publicUrl(bucket, filename) {
  return `https://storage.googleapis.com/${bucket.name}/${filename}`;
}

// Resizes (never upscales) and re-encodes to WebP, which is what makes post
// images light enough for the blog's LCP. GIFs are kept as-is so animations
// survive; anything sharp can't read is stored untouched rather than failing
// the upload.
async function optimizeImage(file) {
  if (file.mimetype === 'image/gif') {
    return { buffer: file.buffer, contentType: file.mimetype, ext: '.gif' };
  }
  try {
    const buffer = await sharp(file.buffer)
      .rotate()
      .resize({ width: MAX_IMAGE_WIDTH, withoutEnlargement: true })
      .webp({ quality: WEBP_QUALITY })
      .toBuffer();
    return { buffer, contentType: 'image/webp', ext: '.webp' };
  } catch (err) {
    console.warn('uploadImage: could not optimize image, storing original:', err.message);
    const ext = path.extname(file.originalname).toLowerCase() || '.jpg';
    return { buffer: file.buffer, contentType: file.mimetype, ext };
  }
}

async function uploadImage(file) {
  const { buffer, contentType, ext } = await optimizeImage(file);
  const filename = `${UPLOAD_PREFIX}${Date.now()}-${crypto.randomBytes(8).toString('hex')}${ext}`;
  const bucket = getBucket();
  const blob = bucket.file(filename);

  await blob.save(buffer, {
    metadata: { contentType, cacheControl: CACHE_CONTROL },
    public: true,
  });

  return publicUrl(bucket, filename);
}

async function listImages() {
  const bucket = getBucket();
  const [files] = await bucket.getFiles({ prefix: UPLOAD_PREFIX });

  return files
    .map((file) => ({
      name: file.name.slice(UPLOAD_PREFIX.length),
      url: publicUrl(bucket, file.name),
      size: Number(file.metadata.size),
      contentType: file.metadata.contentType,
      createdAt: file.metadata.timeCreated,
    }))
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
}

async function deleteImage(name) {
  if (!isValidImageName(name)) return false;

  const bucket = getBucket();
  const file = bucket.file(`${UPLOAD_PREFIX}${name}`);
  const [exists] = await file.exists();
  if (!exists) return false;

  await file.delete();
  return true;
}

module.exports = {
  uploadImage,
  listImages,
  deleteImage,
  isAllowedMimeType,
  ALLOWED_MIME_TYPES,
  MAX_FILE_SIZE_BYTES,
  MAX_IMAGE_WIDTH,
  CACHE_CONTROL,
};
