// A one-colour frame is a failed run: on an iPhone every picture once came back pure white (2 November 2026).
#include "../BlankImage.hpp"
#include <cstdint>
#include <cstdio>
#include <vector>

static int failures = 0;
static void expect(bool ok, const char *what) {
  if (!ok) { std::printf("FAIL %s\n", what); ++failures; }
}

int main() {
  const uint32_t w = 64, h = 64, c = 3;
  const std::vector<uint8_t> white(w * h * c, 255), grey(w * h * c, 128), rgba(w * h * 4, 255);
  std::vector<uint8_t> gradient(w * h * c), onePixel = white;
  for (size_t i = 0; i < gradient.size(); i++) gradient[i] = uint8_t(i / c % 251);
  onePixel[(w * h - 1) * c + 2] = 254;
  expect(ogai::isBlankImage(white.data(), w, h, c), "white is blank");
  expect(ogai::isBlankImage(grey.data(), w, h, c), "any flat colour is blank");
  expect(ogai::isBlankImage(rgba.data(), w, h, 4), "white with alpha is blank");
  expect(ogai::isBlankImage(nullptr, w, h, c), "nothing is blank");
  expect(!ogai::isBlankImage(gradient.data(), w, h, c), "a gradient is a picture");
  expect(!ogai::isBlankImage(onePixel.data(), w, h, c), "one different channel is enough to be a picture");
  if (failures) return 1;
  std::printf("BlankImageTest: all passed\n");
  return 0;
}
