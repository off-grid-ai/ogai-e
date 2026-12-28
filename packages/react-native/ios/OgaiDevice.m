#import <React/RCTBridgeModule.h>
#import <sys/utsname.h>
#import <UIKit/UIKit.h>

/** What iOS says about the phone, for the router: its hardware identifier ("iPhone17,2") and memory. */
@interface OgaiDevice : NSObject <RCTBridgeModule>
@end

@implementation OgaiDevice

RCT_EXPORT_MODULE(OgaiDevice)

+ (BOOL)requiresMainQueueSetup { return NO; }

RCT_EXPORT_METHOD(identity:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
{
  struct utsname info;
  uname(&info);
  NSString *machine = [NSString stringWithCString:info.machine encoding:NSUTF8StringEncoding] ?: @"";
  resolve(@{
    @"os": @"ios",
    @"machine": machine,
    @"model": [UIDevice currentDevice].model ?: @"",
    @"totalMemoryBytes": @((double)[NSProcessInfo processInfo].physicalMemory),
  });
}

@end
