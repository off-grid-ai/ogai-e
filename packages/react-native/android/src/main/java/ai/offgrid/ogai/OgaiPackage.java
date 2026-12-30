package ai.offgrid.ogai;

import ai.offgrid.ogai.litert.LiteRTModule;
import ai.offgrid.ogai.packs.EnginePackModule;
import ai.offgrid.ogai.probe.ProbeModule;

import com.facebook.react.ReactPackage;
import com.facebook.react.bridge.NativeModule;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.uimanager.ViewManager;

import java.util.Arrays;
import java.util.Collections;
import java.util.List;

public class OgaiPackage implements ReactPackage {
  @Override
  public List<NativeModule> createNativeModules(ReactApplicationContext context) {
    return Arrays.asList(new OgaiDeviceModule(context), new ProbeModule(context), new LiteRTModule(context),
        new EnginePackModule(context));
  }

  @Override
  public List<ViewManager> createViewManagers(ReactApplicationContext context) {
    return Collections.emptyList();
  }
}
