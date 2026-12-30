package ai.offgrid.ogai;

import ai.offgrid.ogai.phone.AvailableMemory;
import android.app.ActivityManager;
import android.content.Context;
import android.os.Build;

import com.facebook.react.bridge.Arguments;
import com.facebook.react.bridge.Promise;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReactMethod;
import com.facebook.react.bridge.WritableMap;

/** What Android says about the phone's chip, for the router: the SoC model, maker, board and memory. */
public class OgaiDeviceModule extends ReactContextBaseJavaModule {
  public OgaiDeviceModule(ReactApplicationContext context) {
    super(context);
  }

  @Override
  public String getName() {
    return "OgaiDevice";
  }

  @ReactMethod
  public void identity(Promise promise) {
    try {
      WritableMap out = Arguments.createMap();
      out.putString("os", "android");
      out.putString("socModel", Build.VERSION.SDK_INT >= 31 ? Build.SOC_MODEL : "");
      out.putString("socManufacturer", Build.VERSION.SDK_INT >= 31 ? Build.SOC_MANUFACTURER : "");
      out.putString("hardware", Build.HARDWARE);
      out.putString("model", Build.MODEL);
      out.putDouble("totalMemoryBytes", (double) memoryInfo().totalMem);
      promise.resolve(out);
    } catch (Exception e) {
      promise.reject("ogai_device", e);
    }
  }

  /** What the app may still take, and what the phone has. */
  @ReactMethod
  public void memory(Promise promise) {
    try {
      ActivityManager.MemoryInfo info = memoryInfo();
      WritableMap out = Arguments.createMap();
      out.putDouble("availableBytes", (double) AvailableMemory.INSTANCE.bytes(info));
      out.putDouble("totalBytes", (double) info.totalMem);
      promise.resolve(out);
    } catch (Exception e) {
      promise.reject("ogai_device", e);
    }
  }

  private ActivityManager.MemoryInfo memoryInfo() {
    ActivityManager.MemoryInfo info = new ActivityManager.MemoryInfo();
    ActivityManager am = (ActivityManager) getReactApplicationContext().getSystemService(Context.ACTIVITY_SERVICE);
    am.getMemoryInfo(info);
    return info;
  }
}
