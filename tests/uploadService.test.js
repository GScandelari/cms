const mockGetBucket = jest.fn();
jest.mock('../src/firebase', () => ({ getBucket: mockGetBucket }));

const sharp = require('sharp');
const { uploadImage, listImages, deleteImage, MAX_IMAGE_WIDTH, CACHE_CONTROL } = require('../src/services/uploadService');

afterEach(() => jest.clearAllMocks());

function buildFakeBucket({ files = [] } = {}) {
  const savedFiles = new Map();
  const bucket = {
    name: 'test-bucket.firebasestorage.app',
    file: jest.fn((name) => {
      if (!savedFiles.has(name)) {
        savedFiles.set(name, {
          save: jest.fn().mockResolvedValue(undefined),
          exists: jest.fn().mockResolvedValue([files.some((f) => f.name === name)]),
          delete: jest.fn().mockResolvedValue(undefined),
        });
      }
      return savedFiles.get(name);
    }),
    getFiles: jest.fn().mockResolvedValue([files]),
  };
  return { bucket, savedFiles };
}

function savedCall(bucket) {
  const fileArg = bucket.file.mock.calls[0][0];
  const [buffer, options] = bucket.file(fileArg).save.mock.calls[0];
  return { fileArg, buffer, options };
}

describe('uploadImage', () => {
  it('resizes a large JPEG to WebP with long-lived cache and returns its public URL', async () => {
    const { bucket } = buildFakeBucket();
    mockGetBucket.mockReturnValue(bucket);
    const big = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: '#336699' } }).jpeg().toBuffer();

    const url = await uploadImage({ originalname: 'photo.JPG', mimetype: 'image/jpeg', buffer: big });

    expect(url).toMatch(/^https:\/\/storage\.googleapis\.com\/test-bucket\.firebasestorage\.app\/uploads\/.+\.webp$/);
    const { buffer, options } = savedCall(bucket);
    expect(options).toEqual({ public: true, metadata: { contentType: 'image/webp', cacheControl: CACHE_CONTROL } });
    const meta = await sharp(buffer).metadata();
    expect(meta.format).toBe('webp');
    expect(meta.width).toBe(MAX_IMAGE_WIDTH);
    expect(meta.height).toBe(Math.round((MAX_IMAGE_WIDTH * 2000) / 3000));
  });

  it('never upscales a small image', async () => {
    const { bucket } = buildFakeBucket();
    mockGetBucket.mockReturnValue(bucket);
    const small = await sharp({ create: { width: 400, height: 300, channels: 4, background: '#ffffff00' } }).png().toBuffer();

    await uploadImage({ originalname: 'icon.png', mimetype: 'image/png', buffer: small });

    const meta = await sharp(savedCall(bucket).buffer).metadata();
    expect(meta.width).toBe(400);
  });

  it('keeps GIFs untouched so animations survive', async () => {
    const { bucket } = buildFakeBucket();
    mockGetBucket.mockReturnValue(bucket);
    const gif = Buffer.from('GIF89a-fake');

    const url = await uploadImage({ originalname: 'anim.gif', mimetype: 'image/gif', buffer: gif });

    expect(url).toMatch(/\.gif$/);
    const { buffer, options } = savedCall(bucket);
    expect(buffer).toBe(gif);
    expect(options.metadata).toEqual({ contentType: 'image/gif', cacheControl: CACHE_CONTROL });
  });

  it('stores the original when the image cannot be decoded', async () => {
    const { bucket } = buildFakeBucket();
    mockGetBucket.mockReturnValue(bucket);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

    const url = await uploadImage({ originalname: 'broken.JPG', mimetype: 'image/jpeg', buffer: Buffer.from('x') });

    expect(url).toMatch(/\.jpg$/);
    expect(savedCall(bucket).options.metadata.contentType).toBe('image/jpeg');
    warn.mockRestore();
  });
});

describe('listImages', () => {
  it('maps and sorts files by most recent first', async () => {
    const { bucket } = buildFakeBucket({
      files: [
        { name: 'uploads/old.png', metadata: { size: '10', contentType: 'image/png', timeCreated: '2026-01-01T00:00:00.000Z' } },
        { name: 'uploads/new.png', metadata: { size: '20', contentType: 'image/png', timeCreated: '2026-06-01T00:00:00.000Z' } },
      ],
    });
    mockGetBucket.mockReturnValue(bucket);

    const images = await listImages();

    expect(images.map((i) => i.name)).toEqual(['new.png', 'old.png']);
    expect(images[0]).toEqual({
      name: 'new.png',
      url: 'https://storage.googleapis.com/test-bucket.firebasestorage.app/uploads/new.png',
      size: 20,
      contentType: 'image/png',
      createdAt: '2026-06-01T00:00:00.000Z',
    });
  });
});

describe('deleteImage', () => {
  it('rejects names containing a slash without touching the bucket', async () => {
    const { bucket } = buildFakeBucket();
    mockGetBucket.mockReturnValue(bucket);

    const result = await deleteImage('../secrets/config.json');

    expect(result).toBe(false);
    expect(bucket.file).not.toHaveBeenCalled();
  });

  it('returns false when the image does not exist', async () => {
    const { bucket } = buildFakeBucket({ files: [] });
    mockGetBucket.mockReturnValue(bucket);

    const result = await deleteImage('missing.png');

    expect(result).toBe(false);
  });

  it('deletes the file and returns true when it exists', async () => {
    const { bucket } = buildFakeBucket({ files: [{ name: 'uploads/a.png' }] });
    mockGetBucket.mockReturnValue(bucket);

    const result = await deleteImage('a.png');

    expect(result).toBe(true);
    expect(bucket.file('uploads/a.png').delete).toHaveBeenCalled();
  });
});
