-keep class com.k.rustreader.NativeEngine { *; }
-keep class com.k.rustreader.BridgeDispatcher { *; }
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
