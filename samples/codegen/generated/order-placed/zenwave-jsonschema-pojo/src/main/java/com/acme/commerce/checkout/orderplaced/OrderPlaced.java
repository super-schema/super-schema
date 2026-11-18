
package com.acme.commerce.checkout.orderplaced;

import java.io.Serializable;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import javax.annotation.processing.Generated;
import com.acme.commerce.checkout.orderitem.OrderItem;
import com.acme.finance.billing.money.Money;
import com.fasterxml.jackson.annotation.JsonAnyGetter;
import com.fasterxml.jackson.annotation.JsonAnySetter;
import com.fasterxml.jackson.annotation.JsonIgnore;
import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonPropertyOrder;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;

@JsonInclude(JsonInclude.Include.NON_NULL)
@JsonPropertyOrder({
    "orderId",
    "customerId",
    "items",
    "total",
    "placedAt"
})
@Generated("jsonschema2pojo")
public class OrderPlaced implements Serializable
{

    /**
     * 
     * (Required)
     * 
     */
    @JsonProperty("orderId")
    @NotNull
    private UUID orderId;
    /**
     * 
     * (Required)
     * 
     */
    @JsonProperty("customerId")
    @NotNull
    private String customerId;
    /**
     * 
     * (Required)
     * 
     */
    @JsonProperty("items")
    @Size(min = 1)
    @NotNull
    private List<@Valid OrderItem> items = new ArrayList<OrderItem>();
    /**
     * 
     * (Required)
     * 
     */
    @JsonProperty("total")
    @Valid
    @NotNull
    private Money total;
    /**
     * 
     * (Required)
     * 
     */
    @JsonProperty("placedAt")
    @NotNull
    private OffsetDateTime placedAt;
    @JsonIgnore
    private Map<String, @Valid Object> additionalProperties = new LinkedHashMap<String, Object>();
    protected final static Object NOT_FOUND_VALUE = new Object();
    private final static long serialVersionUID = -3651439977036421353L;

    /**
     * 
     * (Required)
     * 
     */
    @JsonProperty("orderId")
    public UUID getOrderId() {
        return orderId;
    }

    /**
     * 
     * (Required)
     * 
     */
    @JsonProperty("orderId")
    public void setOrderId(UUID orderId) {
        this.orderId = orderId;
    }

    public OrderPlaced withOrderId(UUID orderId) {
        this.orderId = orderId;
        return this;
    }

    /**
     * 
     * (Required)
     * 
     */
    @JsonProperty("customerId")
    public String getCustomerId() {
        return customerId;
    }

    /**
     * 
     * (Required)
     * 
     */
    @JsonProperty("customerId")
    public void setCustomerId(String customerId) {
        this.customerId = customerId;
    }

    public OrderPlaced withCustomerId(String customerId) {
        this.customerId = customerId;
        return this;
    }

    /**
     * 
     * (Required)
     * 
     */
    @JsonProperty("items")
    public List<OrderItem> getItems() {
        return items;
    }

    /**
     * 
     * (Required)
     * 
     */
    @JsonProperty("items")
    public void setItems(List<OrderItem> items) {
        this.items = items;
    }

    public OrderPlaced withItems(List<OrderItem> items) {
        this.items = items;
        return this;
    }

    /**
     * 
     * (Required)
     * 
     */
    @JsonProperty("total")
    public Money getTotal() {
        return total;
    }

    /**
     * 
     * (Required)
     * 
     */
    @JsonProperty("total")
    public void setTotal(Money total) {
        this.total = total;
    }

    public OrderPlaced withTotal(Money total) {
        this.total = total;
        return this;
    }

    /**
     * 
     * (Required)
     * 
     */
    @JsonProperty("placedAt")
    public OffsetDateTime getPlacedAt() {
        return placedAt;
    }

    /**
     * 
     * (Required)
     * 
     */
    @JsonProperty("placedAt")
    public void setPlacedAt(OffsetDateTime placedAt) {
        this.placedAt = placedAt;
    }

    public OrderPlaced withPlacedAt(OffsetDateTime placedAt) {
        this.placedAt = placedAt;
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

    public OrderPlaced withAdditionalProperty(String name, Object value) {
        this.additionalProperties.put(name, value);
        return this;
    }

    protected boolean declaredProperty(String name, Object value) {
        if ("orderId".equals(name)) {
            if (value instanceof UUID) {
                setOrderId(((UUID) value));
            } else {
                throw new IllegalArgumentException(("property \"orderId\" is of type \"java.util.UUID\", but got "+ value.getClass().toString()));
            }
            return true;
        } else {
            if ("customerId".equals(name)) {
                if (value instanceof String) {
                    setCustomerId(((String) value));
                } else {
                    throw new IllegalArgumentException(("property \"customerId\" is of type \"java.lang.String\", but got "+ value.getClass().toString()));
                }
                return true;
            } else {
                if ("items".equals(name)) {
                    if (value instanceof List) {
                        setItems(((List<@Valid OrderItem> ) value));
                    } else {
                        throw new IllegalArgumentException(("property \"items\" is of type \"java.util.List<com.acme.commerce.checkout.orderitem.OrderItem>\", but got "+ value.getClass().toString()));
                    }
                    return true;
                } else {
                    if ("total".equals(name)) {
                        if (value instanceof Money) {
                            setTotal(((Money) value));
                        } else {
                            throw new IllegalArgumentException(("property \"total\" is of type \"com.acme.finance.billing.money.Money\", but got "+ value.getClass().toString()));
                        }
                        return true;
                    } else {
                        if ("placedAt".equals(name)) {
                            if (value instanceof OffsetDateTime) {
                                setPlacedAt(((OffsetDateTime) value));
                            } else {
                                throw new IllegalArgumentException(("property \"placedAt\" is of type \"java.time.OffsetDateTime\", but got "+ value.getClass().toString()));
                            }
                            return true;
                        } else {
                            return false;
                        }
                    }
                }
            }
        }
    }

    protected Object declaredPropertyOrNotFound(String name, Object notFoundValue) {
        if ("orderId".equals(name)) {
            return getOrderId();
        } else {
            if ("customerId".equals(name)) {
                return getCustomerId();
            } else {
                if ("items".equals(name)) {
                    return getItems();
                } else {
                    if ("total".equals(name)) {
                        return getTotal();
                    } else {
                        if ("placedAt".equals(name)) {
                            return getPlacedAt();
                        } else {
                            return notFoundValue;
                        }
                    }
                }
            }
        }
    }

    @SuppressWarnings({
        "unchecked"
    })
    public<T >T get(String name) {
        Object value = declaredPropertyOrNotFound(name, OrderPlaced.NOT_FOUND_VALUE);
        if (OrderPlaced.NOT_FOUND_VALUE!= value) {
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

    public OrderPlaced with(String name, Object value) {
        if (!declaredProperty(name, value)) {
            getAdditionalProperties().put(name, ((Object) value));
        }
        return this;
    }

    @Override
    public String toString() {
        StringBuilder sb = new StringBuilder();
        sb.append(OrderPlaced.class.getName()).append('@').append(Integer.toHexString(System.identityHashCode(this))).append('[');
        sb.append("orderId");
        sb.append('=');
        sb.append(((this.orderId == null)?"<null>":this.orderId));
        sb.append(',');
        sb.append("customerId");
        sb.append('=');
        sb.append(((this.customerId == null)?"<null>":this.customerId));
        sb.append(',');
        sb.append("items");
        sb.append('=');
        sb.append(((this.items == null)?"<null>":this.items));
        sb.append(',');
        sb.append("total");
        sb.append('=');
        sb.append(((this.total == null)?"<null>":this.total));
        sb.append(',');
        sb.append("placedAt");
        sb.append('=');
        sb.append(((this.placedAt == null)?"<null>":this.placedAt));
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
        result = ((result* 31)+((this.total == null)? 0 :this.total.hashCode()));
        result = ((result* 31)+((this.orderId == null)? 0 :this.orderId.hashCode()));
        result = ((result* 31)+((this.customerId == null)? 0 :this.customerId.hashCode()));
        result = ((result* 31)+((this.additionalProperties == null)? 0 :this.additionalProperties.hashCode()));
        result = ((result* 31)+((this.items == null)? 0 :this.items.hashCode()));
        result = ((result* 31)+((this.placedAt == null)? 0 :this.placedAt.hashCode()));
        return result;
    }

    @Override
    public boolean equals(Object other) {
        if (other == this) {
            return true;
        }
        if ((other instanceof OrderPlaced) == false) {
            return false;
        }
        OrderPlaced rhs = ((OrderPlaced) other);
        return (((((((this.total == rhs.total)||((this.total!= null)&&this.total.equals(rhs.total)))&&((this.orderId == rhs.orderId)||((this.orderId!= null)&&this.orderId.equals(rhs.orderId))))&&((this.customerId == rhs.customerId)||((this.customerId!= null)&&this.customerId.equals(rhs.customerId))))&&((this.additionalProperties == rhs.additionalProperties)||((this.additionalProperties!= null)&&this.additionalProperties.equals(rhs.additionalProperties))))&&((this.items == rhs.items)||((this.items!= null)&&this.items.equals(rhs.items))))&&((this.placedAt == rhs.placedAt)||((this.placedAt!= null)&&this.placedAt.equals(rhs.placedAt))));
    }

}
