#import <React/RCTBridgeModule.h>
#import <Accelerate/Accelerate.h>
#import <CoreGraphics/CoreGraphics.h>
#import <ImageIO/ImageIO.h>

/** Reads pictures for the small models that label them. android/.../label/PicturePixels.kt does the same sums. */
@interface OgaiPicture : NSObject <RCTBridgeModule>
@end

/** The two old pixels a new one falls between, and how much of the second it takes. */
typedef struct { size_t first, second; float share; } OgaiSpot;

static OgaiSpot OgaiSpotFor(size_t index, size_t from, size_t to)
{
  float center = ((float)index + 0.5f) * from / to - 0.5f;
  center = MIN(MAX(center, 0.0f), (float)from - 1);
  size_t first = (size_t)center;
  return (OgaiSpot){ first, MIN(first + 1, from - 1), center - first };
}

/** Each new pixel is a mix of the four it falls between, as OpenCV's linear resize does it. */
static void OgaiStretch(const uint8_t *from, size_t fromWidth, size_t fromHeight, uint8_t *to, size_t width, size_t height)
{
  for (size_t y = 0; y < height; y++) {
    OgaiSpot row = OgaiSpotFor(y, fromHeight, height);
    const uint8_t *above = from + row.first * fromWidth * 4, *below = from + row.second * fromWidth * 4;
    for (size_t x = 0; x < width; x++) {
      OgaiSpot column = OgaiSpotFor(x, fromWidth, width);
      for (size_t color = 0; color < 3; color++) {
        size_t left = column.first * 4 + color, right = column.second * 4 + color;
        float top = above[left] + (above[right] - above[left]) * column.share;
        float bottom = below[left] + (below[right] - below[left]) * column.share;
        *to++ = (uint8_t)(top + (bottom - top) * row.share + 0.5f);
      }
    }
  }
}

/** The picture's pixels as they are stored, red, green, blue and alpha, or nil when it is no picture. */
static NSMutableData *OgaiStoredPixels(NSString *path, size_t *width, size_t *height, int *turn)
{
  CGImageSourceRef source = CGImageSourceCreateWithURL((__bridge CFURLRef)[NSURL fileURLWithPath:path], NULL);
  if (!source) return nil;
  NSDictionary *about = CFBridgingRelease(CGImageSourceCopyPropertiesAtIndex(source, 0, NULL));
  int said = [about[(id)kCGImagePropertyOrientation] intValue];
  *turn = said >= 1 && said <= 8 ? said : 1;
  CGImageRef image = CGImageSourceCreateImageAtIndex(source, 0, NULL);
  CFRelease(source);
  if (!image) return nil;
  *width = CGImageGetWidth(image);
  *height = CGImageGetHeight(image);
  NSMutableData *pixels = [NSMutableData dataWithLength:*width * *height * 4];
  // Drawn in the picture's own colors, so their numbers stay as the file has them, which is how models are trained.
  CGColorSpaceRef own = CGImageGetColorSpace(image);
  BOOL keeps = own && CGColorSpaceGetModel(own) == kCGColorSpaceModelRGB && CGColorSpaceSupportsOutput(own);
  CGColorSpaceRef colors = keeps ? CGColorSpaceRetain(own) : CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
  CGContextRef canvas = pixels ? CGBitmapContextCreate(pixels.mutableBytes, *width, *height, 8, *width * 4, colors,
    (CGBitmapInfo)kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big) : NULL;
  CGColorSpaceRelease(colors);
  if (canvas) {
    CGContextSetBlendMode(canvas, kCGBlendModeCopy);
    CGContextDrawImage(canvas, CGRectMake(0, 0, *width, *height), image);
    CGContextRelease(canvas);
  }
  CGImageRelease(image);
  if (!canvas) return nil;
  vImage_Buffer all = { pixels.mutableBytes, *height, *width, *width * 4 };
  vImageUnpremultiplyData_RGBA8888(&all, &all, kvImageNoFlags);
  return pixels;
}

/** Red, green and blue bytes, row by row, upright and stretched to this size. */
static NSData *OgaiPicturePixels(NSString *path, size_t width, size_t height)
{
  size_t fromWidth = 0, fromHeight = 0;
  int turn = 1;
  NSData *from = OgaiStoredPixels(path, &fromWidth, &fromHeight, &turn);
  if (!from) return nil;
  // 5 and up lie on their side.
  size_t storedWidth = turn >= 5 ? height : width, storedHeight = turn >= 5 ? width : height;
  NSMutableData *stored = [NSMutableData dataWithLength:width * height * 3];
  OgaiStretch(from.bytes, fromWidth, fromHeight, stored.mutableBytes, storedWidth, storedHeight);
  if (turn == 1) return stored;
  NSMutableData *upright = [NSMutableData dataWithLength:stored.length];
  const uint8_t *read = stored.bytes;
  uint8_t *write = upright.mutableBytes;
  size_t right = storedWidth - 1, bottom = storedHeight - 1;
  for (size_t y = 0; y < height; y++) {
    for (size_t x = 0; x < width; x++) {
      size_t column = x, row = y;
      switch (turn) {
        case 2: column = right - x; break;
        case 3: column = right - x; row = bottom - y; break;
        case 4: row = bottom - y; break;
        case 5: column = y; row = x; break;
        case 6: column = y; row = bottom - x; break;
        case 7: column = right - y; row = bottom - x; break;
        case 8: column = right - y; row = x; break;
      }
      memcpy(write, read + (row * storedWidth + column) * 3, 3);
      write += 3;
    }
  }
  return upright;
}

@implementation OgaiPicture

RCT_EXPORT_MODULE(OgaiPicture)

+ (BOOL)requiresMainQueueSetup { return NO; }

- (dispatch_queue_t)methodQueue
{
  return dispatch_queue_create("ai.offgrid.ogai.picture", DISPATCH_QUEUE_SERIAL);
}

/** The picture as red, green and blue bytes in base64, stretched to this size. */
RCT_EXPORT_METHOD(read:(NSString *)path
                  width:(double)width
                  height:(double)height
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
{
  NSData *pixels = OgaiPicturePixels(path, (size_t)width, (size_t)height);
  if (pixels) resolve([pixels base64EncodedStringWithOptions:0]);
  else reject(@"unreadable", [NSString stringWithFormat:@"%@ is missing, or is not a picture.", path.lastPathComponent], nil);
}

@end
