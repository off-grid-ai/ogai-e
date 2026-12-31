import path from 'node:path';

/** The reader that ships beside ort-server: PaddleOCR's PP-OCRv4, for English and Chinese. */
export const PAGE_READER = 'pp-ocr-v4';
/** Where it is kept, from ort-server's own folder. */
export const PAGE_READER_FILE = path.join('ocr', 'rec.onnx');
