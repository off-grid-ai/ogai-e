#import <React/RCTBridgeModule.h>

@interface RCT_EXTERN_REMAP_MODULE(OgaiSpeech, OgaiSpeech, NSObject)

RCT_EXTERN_METHOD(voices:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(synthesize:(NSString *)text
                  voiceId:(nullable NSString *)voiceId
                  speed:(double)speed
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(stop)

RCT_EXTERN_METHOD(canRecognize:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(transcribe:(NSString *)path
                  language:(NSString *)language
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)

@end
