package com.gathin.cameratest;

import java.time.Instant;
import java.time.LocalDateTime;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;

final class EventTimestamp {
    private EventTimestamp(){}
    static String normalize(String raw){
        String value=raw==null?"":raw.trim();
        if(value.matches("\\d{4}-\\d{2}-\\d{2} \\d{2}:.*"))
            value=value.substring(0,10)+"T"+value.substring(11);
        if(value.matches(".*[+-]\\d{4}$"))
            value=value.substring(0,value.length()-2)+":"+value.substring(value.length()-2);
        return value;
    }
    static String format(String raw){
        String value=normalize(raw);
        if(value.isEmpty())return "Missing";
        if(value.matches("[0-9]{10}"))return "Epoch seconds";
        if(value.matches("[0-9]{13}"))return "Epoch milliseconds";
        if(value.matches("[0-9]{16}"))return "Epoch microseconds";
        try{OffsetDateTime.parse(value,DateTimeFormatter.ISO_OFFSET_DATE_TIME);return "ISO with offset";}catch(Exception ignored){}
        try{LocalDateTime.parse(value,DateTimeFormatter.ISO_LOCAL_DATE_TIME);return "ISO without offset";}catch(Exception ignored){}
        return "Other / invalid";
    }
    static long parse(String raw,ZoneId assumedZone){
        String value=normalize(raw);
        try{
            if(value.matches("[0-9]{10}"))return Long.parseLong(value)*1000L;
            if(value.matches("[0-9]{13}"))return Long.parseLong(value);
            if(value.matches("[0-9]{16}"))return Long.parseLong(value)/1000L;
            try{return OffsetDateTime.parse(value,DateTimeFormatter.ISO_OFFSET_DATE_TIME).toInstant().toEpochMilli();}
            catch(java.time.format.DateTimeParseException ignored){}
            LocalDateTime local=LocalDateTime.parse(value,DateTimeFormatter.ISO_LOCAL_DATE_TIME);
            if(assumedZone.getRules().getValidOffsets(local).size()!=1)return -1;
            return local.atZone(assumedZone).toInstant().toEpochMilli();
        }catch(Exception e){return -1;}
    }
    static String display(long time){
        if(time<=0)return "None";
        return DateTimeFormatter.ofPattern("MMM d h:mm:ss a z",java.util.Locale.US)
            .withZone(ZoneId.systemDefault()).format(Instant.ofEpochMilli(time));
    }
    static ZoneId zone(boolean local){return local?ZoneId.systemDefault():ZoneOffset.UTC;}
}
