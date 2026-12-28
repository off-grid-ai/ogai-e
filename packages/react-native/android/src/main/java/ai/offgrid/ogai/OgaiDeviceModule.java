package ai.offgrid.ogai;

import android.app.ActivityManager;
import android.content.Context;
import android.os.Build;
import android.system.Os;
import android.util.Log;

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
      ActivityManager am = (ActivityManager) getReactApplicationContext().getSystemService(Context.ACTIVITY_SERVICE);
      if (am != null) {
        ActivityManager.MemoryInfo info = new ActivityManager.MemoryInfo();
        am.getMemoryInfo(info);
        out.putDouble("totalMemoryBytes", (double) info.totalMem);
      }
      promise.resolve(out);
    } catch (Exception e) {
      promise.reject("ogai_device", e);
    }
  }

  /**
   * Loads llama.rn's native core, then asks the Hexagon backend for one NPU session instead of llama.rn's 16.
   * The backend opens every session it is asked for the first time the engine is touched, and on the Galaxy S25
   * Ultra the second session never returns, so the app would hang before its first answer. The router only ever
   * uses HTP0. Call it before any other llama.rn call; it resolves false when llama.rn is not installed.
   * Drop this once the pinned llama.rn defaults to one session and bounds its probe (engine thread fix).
   */
  @ReactMethod
  public void prepareEngine(Promise promise) {
    try {
      Class<?> rnllama = Class.forName("com.rnllama.RNLlama");
      Object loaded = rnllama.getMethod("loadNative", ReactApplicationContext.class).invoke(null, getReactApplicationContext());
      Os.setenv("GGML_HEXAGON_DEVICES", "1", true);
      promise.resolve(Boolean.TRUE.equals(loaded));
    } catch (ClassNotFoundException e) {
      promise.resolve(false);
    } catch (Exception e) {
      Log.w("OgaiDevice", "Could not prepare the engine", e);
      promise.resolve(false);
    }
  }
}
