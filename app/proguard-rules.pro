# Methods the page calls through window.Android must keep their names.
-keepclassmembers class com.lamorasagan.tv.MainActivity$Bridge {
    @android.webkit.JavascriptInterface <methods>;
}
-keepattributes JavascriptInterface
