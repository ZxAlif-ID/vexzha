-keep class com.vexzha.app.** { *; }
-keepclassmembers class * {
    @com.getcapacitor.PluginMethod <methods>;
}
-keepattributes *Annotation*
-dontwarn okio.**
-dontwarn okhttp3.**
