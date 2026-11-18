
package com.acme.identity.accounts.accountchanged;

import java.io.Serializable;
import java.time.OffsetDateTime;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.Map;
import javax.annotation.processing.Generated;
import com.fasterxml.jackson.annotation.JsonAnyGetter;
import com.fasterxml.jackson.annotation.JsonAnySetter;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonIgnore;
import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonPropertyOrder;
import com.fasterxml.jackson.annotation.JsonValue;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotNull;

@JsonInclude(JsonInclude.Include.NON_NULL)
@JsonPropertyOrder({
    "accountId",
    "status",
    "changedAt"
})
@Generated("jsonschema2pojo")
public class AccountChanged implements Serializable
{

    /**
     * 
     * (Required)
     * 
     */
    @JsonProperty("accountId")
    @NotNull
    private String accountId;
    /**
     * 
     * (Required)
     * 
     */
    @JsonProperty("status")
    @NotNull
    private AccountChanged.Status status;
    @JsonProperty("changedAt")
    private OffsetDateTime changedAt;
    @JsonIgnore
    private Map<String, @Valid Object> additionalProperties = new LinkedHashMap<String, Object>();
    protected final static Object NOT_FOUND_VALUE = new Object();
    private final static long serialVersionUID = -2769961690043885821L;

    /**
     * 
     * (Required)
     * 
     */
    @JsonProperty("accountId")
    public String getAccountId() {
        return accountId;
    }

    /**
     * 
     * (Required)
     * 
     */
    @JsonProperty("accountId")
    public void setAccountId(String accountId) {
        this.accountId = accountId;
    }

    public AccountChanged withAccountId(String accountId) {
        this.accountId = accountId;
        return this;
    }

    /**
     * 
     * (Required)
     * 
     */
    @JsonProperty("status")
    public AccountChanged.Status getStatus() {
        return status;
    }

    /**
     * 
     * (Required)
     * 
     */
    @JsonProperty("status")
    public void setStatus(AccountChanged.Status status) {
        this.status = status;
    }

    public AccountChanged withStatus(AccountChanged.Status status) {
        this.status = status;
        return this;
    }

    @JsonProperty("changedAt")
    public OffsetDateTime getChangedAt() {
        return changedAt;
    }

    @JsonProperty("changedAt")
    public void setChangedAt(OffsetDateTime changedAt) {
        this.changedAt = changedAt;
    }

    public AccountChanged withChangedAt(OffsetDateTime changedAt) {
        this.changedAt = changedAt;
        return this;
    }

    @JsonAnyGetter
    public Map<String, Object> getAdditionalProperties() {
        return this.additionalProperties;
    }

    @JsonAnySetter
    public void setAdditionalProperty(String name, Object value) {
        this.additionalProperties.put(name, value);
    }

    public AccountChanged withAdditionalProperty(String name, Object value) {
        this.additionalProperties.put(name, value);
        return this;
    }

    protected boolean declaredProperty(String name, Object value) {
        if ("accountId".equals(name)) {
            if (value instanceof String) {
                setAccountId(((String) value));
            } else {
                throw new IllegalArgumentException(("property \"accountId\" is of type \"java.lang.String\", but got "+ value.getClass().toString()));
            }
            return true;
        } else {
            if ("status".equals(name)) {
                if (value instanceof AccountChanged.Status) {
                    setStatus(((AccountChanged.Status) value));
                } else {
                    throw new IllegalArgumentException(("property \"status\" is of type \"com.acme.identity.accounts.accountchanged.AccountChanged.Status\", but got "+ value.getClass().toString()));
                }
                return true;
            } else {
                if ("changedAt".equals(name)) {
                    if (value instanceof OffsetDateTime) {
                        setChangedAt(((OffsetDateTime) value));
                    } else {
                        throw new IllegalArgumentException(("property \"changedAt\" is of type \"java.time.OffsetDateTime\", but got "+ value.getClass().toString()));
                    }
                    return true;
                } else {
                    return false;
                }
            }
        }
    }

    protected Object declaredPropertyOrNotFound(String name, Object notFoundValue) {
        if ("accountId".equals(name)) {
            return getAccountId();
        } else {
            if ("status".equals(name)) {
                return getStatus();
            } else {
                if ("changedAt".equals(name)) {
                    return getChangedAt();
                } else {
                    return notFoundValue;
                }
            }
        }
    }

    @SuppressWarnings({
        "unchecked"
    })
    public<T >T get(String name) {
        Object value = declaredPropertyOrNotFound(name, AccountChanged.NOT_FOUND_VALUE);
        if (AccountChanged.NOT_FOUND_VALUE!= value) {
            return ((T) value);
        } else {
            return ((T) getAdditionalProperties().get(name));
        }
    }

    public void set(String name, Object value) {
        if (!declaredProperty(name, value)) {
            getAdditionalProperties().put(name, ((Object) value));
        }
    }

    public AccountChanged with(String name, Object value) {
        if (!declaredProperty(name, value)) {
            getAdditionalProperties().put(name, ((Object) value));
        }
        return this;
    }

    @Override
    public String toString() {
        StringBuilder sb = new StringBuilder();
        sb.append(AccountChanged.class.getName()).append('@').append(Integer.toHexString(System.identityHashCode(this))).append('[');
        sb.append("accountId");
        sb.append('=');
        sb.append(((this.accountId == null)?"<null>":this.accountId));
        sb.append(',');
        sb.append("status");
        sb.append('=');
        sb.append(((this.status == null)?"<null>":this.status));
        sb.append(',');
        sb.append("changedAt");
        sb.append('=');
        sb.append(((this.changedAt == null)?"<null>":this.changedAt));
        sb.append(',');
        sb.append("additionalProperties");
        sb.append('=');
        sb.append(((this.additionalProperties == null)?"<null>":this.additionalProperties));
        sb.append(',');
        if (sb.charAt((sb.length()- 1)) == ',') {
            sb.setCharAt((sb.length()- 1), ']');
        } else {
            sb.append(']');
        }
        return sb.toString();
    }

    @Override
    public int hashCode() {
        int result = 1;
        result = ((result* 31)+((this.accountId == null)? 0 :this.accountId.hashCode()));
        result = ((result* 31)+((this.changedAt == null)? 0 :this.changedAt.hashCode()));
        result = ((result* 31)+((this.additionalProperties == null)? 0 :this.additionalProperties.hashCode()));
        result = ((result* 31)+((this.status == null)? 0 :this.status.hashCode()));
        return result;
    }

    @Override
    public boolean equals(Object other) {
        if (other == this) {
            return true;
        }
        if ((other instanceof AccountChanged) == false) {
            return false;
        }
        AccountChanged rhs = ((AccountChanged) other);
        return (((((this.accountId == rhs.accountId)||((this.accountId!= null)&&this.accountId.equals(rhs.accountId)))&&((this.changedAt == rhs.changedAt)||((this.changedAt!= null)&&this.changedAt.equals(rhs.changedAt))))&&((this.additionalProperties == rhs.additionalProperties)||((this.additionalProperties!= null)&&this.additionalProperties.equals(rhs.additionalProperties))))&&((this.status == rhs.status)||((this.status!= null)&&this.status.equals(rhs.status))));
    }

    @Generated("jsonschema2pojo")
    public enum Status {

        ACTIVE("ACTIVE"),
        SUSPENDED("SUSPENDED"),
        CLOSED("CLOSED");
        private final String value;
        private final static Map<String, AccountChanged.Status> CONSTANTS = new HashMap<String, AccountChanged.Status>();

        static {
            for (AccountChanged.Status c: values()) {
                CONSTANTS.put(c.value, c);
            }
        }

        Status(String value) {
            this.value = value;
        }

        @Override
        public String toString() {
            return this.value;
        }

        @JsonValue
        public String value() {
            return this.value;
        }

        @JsonCreator
        public static AccountChanged.Status fromValue(String value) {
            AccountChanged.Status constant = CONSTANTS.get(value);
            if (constant == null) {
                throw new IllegalArgumentException(value);
            } else {
                return constant;
            }
        }

    }

}
