package ai.offgrid.ogai;

import ai.offgrid.ogai.label.PictureModule;
import ai.offgrid.ogai.litert.LiteRTModule;
import ai.offgrid.ogai.media.SdCppModule;
import ai.offgrid.ogai.packs.EnginePackModule;
import ai.offgrid.ogai.probe.ProbeModule;
import ai.offgrid.ogai.speech.SpeechModule;

import com.facebook.react.ReactPackage;
import com.facebook.react.bridge.NativeModule;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.uimanager.ViewManager;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;

public class OgaiPackage implements ReactPackage {
  @Override
  public List<NativeModule> createNativeModules(ReactApplicationContext context) {
    List<NativeModule> modules = new ArrayList<>(
        Arrays.asList(new OgaiDeviceModule(context), new ProbeModule(context), new LiteRTModule(context),
            new EnginePackModule(context), new SpeechModule(context), new PictureModule(context)));
    // Pictures and clips, in an app that was built with them (ogaiMedia in build.gradle). Their engines are for 64-bit phones.
    if (BuildConfig.OGAI_MEDIA && android.os.Process.is64Bit()) {
      modules.add(new SdCppModule(context));
      addIfAsked("ai.offgrid.ogai.media.LocalDreamModule", modules, context);
    }
    addIfAsked("ai.offgrid.ogai.onnx.OnnxModule", modules, context);
    return modules;
  }

  /** An engine that is in the app only when it asked for it in build.gradle (ogaiLocalDream, ogaiOnnx), its class included. */
  private static void addIfAsked(String name, List<NativeModule> modules, ReactApplicationContext context) {
    try {
      modules.add((NativeModule) Class.forName(name)
          .getConstructor(ReactApplicationContext.class).newInstance(context));
    } catch (ClassNotFoundException notAskedFor) {
      // run() says so when a model needs it.
    } catch (ReflectiveOperationException error) {
      throw new IllegalStateException(name + " could not start.", error);
    }
  }

  @Override
  public List<ViewManager> createViewManagers(ReactApplicationContext context) {
    return Collections.emptyList();
  }
}
