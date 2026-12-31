package ai.offgrid.ogai.media

import org.junit.Assert.assertEquals
import org.junit.Test

/** A phone gets the fast video engine only when every core has the instructions it is built with. */
class SdCppLibraryTest {
    private fun cpuInfo(vararg cores: String) =
        cores.withIndex().joinToString("\n\n") { (i, features) -> "processor\t: $i\nBogoMIPS\t: 38.40\nFeatures\t: $features\nCPU part\t: 0xd05" }

    private val a53 = "fp asimd evtstrm aes pmull sha1 sha2 crc32 cpuid"
    private val a55 = "fp asimd evtstrm aes pmull sha1 sha2 crc32 atomics fphp asimdhp cpuid asimdrdm lrcpc dcpop asimddp"

    @Test fun aRecentPhoneGetsTheFastEngine() = assertEquals(SdCppLibrary.FAST, SdCppLibrary.forProcessor(cpuInfo(a55, a55)))
    @Test fun aPhoneWithoutTheInstructionsGetsTheOther() = assertEquals(SdCppLibrary.COMPAT, SdCppLibrary.forProcessor(cpuInfo(a53, a53)))
    @Test fun oneCoreWithoutThemIsEnough() = assertEquals(SdCppLibrary.COMPAT, SdCppLibrary.forProcessor(cpuInfo(a55, a53)))
    @Test fun dotProductAloneIsNotEnough() = assertEquals(SdCppLibrary.COMPAT, SdCppLibrary.forProcessor(cpuInfo(a55.replace(" asimdhp", ""))))
    @Test fun anUnreadableListIsNotTrusted() = assertEquals(SdCppLibrary.COMPAT, SdCppLibrary.forProcessor(""))
}
