#import <React/RCTBridgeModule.h>
#import <mach/mach.h>
#import <os/proc.h>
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

/** Pages the whole phone can hand out without closing anything, or 0 when it does not say. */
static double OgaiFreeOnPhone(void)
{
  vm_statistics64_data_t stats;
  mach_msg_type_number_t count = HOST_VM_INFO64_COUNT;
  mach_port_t host = mach_host_self();
  kern_return_t read = host_statistics64(host, HOST_VM_INFO64, (host_info64_t)&stats, &count);
  mach_port_deallocate(mach_task_self(), host);
  if (read != KERN_SUCCESS) return 0;
  return ((double)stats.free_count + stats.inactive_count + stats.purgeable_count) * vm_kernel_page_size;
}

/** What the app may still take before iOS closes it, what the whole phone can hand out, and what the phone has. The
 *  app's own limit can be far off while the phone is short of pages, and iOS closes the app then too. */
RCT_EXPORT_METHOD(memory:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
{
  resolve(@{
    @"availableBytes": @((double)os_proc_available_memory()),
    @"phoneAvailableBytes": @(OgaiFreeOnPhone()),
    @"totalBytes": @((double)[NSProcessInfo processInfo].physicalMemory),
  });
}

@end
