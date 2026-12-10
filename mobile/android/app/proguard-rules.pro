# ChatX release proguard rules (WebView JS bridge)
-keepclassmembers class com.anand.chatx.MainActivity$ChatXNativeBridge {
    @android.webkit.JavascriptInterface <methods>;
}
