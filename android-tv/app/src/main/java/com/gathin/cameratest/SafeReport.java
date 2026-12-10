package com.gathin.cameratest;

import java.util.*;
import java.util.regex.Pattern;

/** Removes identifying values from diagnostic report text before it is shared. */
final class SafeReport {
    private static final Pattern URL=Pattern.compile("\\b[a-zA-Z][a-zA-Z0-9+.-]*://[^\\s'\"]+");
    private static final Pattern EMAIL=Pattern.compile("[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}");
    private static final Pattern ADDRESS=Pattern.compile("\\b\\d{1,3}(?:\\.\\d{1,3}){3}(?::\\d+)?\\b");
    private static final Pattern ID=Pattern.compile("\\b[A-Za-z0-9_-]{32,}\\b");
    private SafeReport(){}
    static String sanitize(String text,List<String> cameraNames){
        List<String> names=new ArrayList<>();
        for(String n:cameraNames){String t=n==null?"":n.trim();if(t.length()>1&&!names.contains(t))names.add(t);}
        names.sort((a,b)->Integer.compare(b.length(),a.length()));
        String out=text;
        for(int i=0;i<names.size();i++)out=Pattern.compile(Pattern.quote(names.get(i)),Pattern.CASE_INSENSITIVE).matcher(out).replaceAll("Camera "+(names.size()-i));
        out=URL.matcher(out).replaceAll("[url]");
        out=EMAIL.matcher(out).replaceAll("[email]");
        out=ADDRESS.matcher(out).replaceAll("[address]");
        return ID.matcher(out).replaceAll("[id]");
    }
}
