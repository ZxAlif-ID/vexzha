# App & Capacitor plugins
-keep class com.vexzha.app.** { *; }
-keep @com.getcapacitor.annotation.CapacitorPlugin class * { *; }
-keep class * extends com.getcapacitor.Plugin { *; }
-keep class * extends com.getcapacitor.BridgeActivity { *; }
-keep class com.getcapacitor.** { *; }
-keep class com.capacitorjs.** { *; }
-keep class com.getcapacitor.community.** { *; }
-keep class ee.forgr.biometric.** { *; }
-keep class io.ionic.libs.** { *; }
-keep class androidx.biometric.** { *; }
-keep class * extends androidx.startup.Initializer { *; }

-keepclassmembers class * {
    @com.getcapacitor.PluginMethod <methods>;
    @com.getcapacitor.annotation.ActivityCallback <methods>;
    @com.getcapacitor.annotation.PermissionCallback <methods>;
    @android.webkit.JavascriptInterface <methods>;
    native <methods>;
}

# Embedded native/python download engines (youtubedl-android, ffmpeg, aria2c)
-keep class com.yausername.** { *; }
-keep class org.apache.commons.compress.** { *; }
-keep class org.apache.commons.io.** { *; }
-keep class com.fasterxml.jackson.** { *; }
-keep class com.google.gson.** { *; }
-keep class kotlin.** { *; }
-keep class kotlinx.** { *; }

-keepattributes *Annotation*,Signature,InnerClasses,EnclosingMethod,Exceptions

-dontwarn okio.**
-dontwarn okhttp3.**
-dontwarn org.apache.commons.**
-dontwarn org.conscrypt.**
-dontwarn org.bouncycastle.**
-dontwarn org.openjsse.**
-dontwarn javax.naming.**
-dontwarn javax.servlet.**
-dontwarn java.awt.**
-dontwarn java.beans.**
-dontwarn org.w3c.dom.bootstrap.**
-dontwarn sun.misc.**
-dontwarn org.slf4j.**
-dontwarn org.junit.**
-dontwarn com.google.errorprone.**
